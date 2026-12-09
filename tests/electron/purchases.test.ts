import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { initDatabase, closeDatabase } = require('../../electron/db/client.cjs');
const { seedDefaultSettings } = require('../../electron/db/seed.cjs');
const {
  listCategories,
  createSize,
  createColor,
} = require('../../electron/services/catalog.service.cjs');
const { createDesign } = require('../../electron/services/designs.service.cjs');
const { createVariant, updateVariant } = require('../../electron/services/variants.service.cjs');
const {
  consumeStockFifo,
  listInventory,
  verifyStockIntegrity,
} = require('../../electron/services/inventory.service.cjs');
const {
  listSuppliers,
  getSupplier,
  createSupplier,
  updateSupplier,
} = require('../../electron/services/suppliers.service.cjs');
const {
  allocateInvoiceDiscountDeterministically,
  splitItemCostIntoBatches,
  createPurchaseDraft,
  updatePurchaseDraft,
  deletePurchaseDraft,
  confirmPurchaseInvoice,
  voidPurchaseInvoice,
  listPurchaseInvoices,
  getPurchaseInvoice,
} = require('../../electron/services/purchases.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');
const ACTOR = { actorId: 'owner_1', actorName: 'owner@poshak.pk' };

describe('Stage 2 — Suppliers & Purchase Invoices (Phase 3A Backend)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  async function setupEnv() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-p3a-'));
    tempDirs.push(root);
    const imagesDir = path.join(root, 'images');
    fs.mkdirSync(imagesDir, { recursive: true });

    const conn = await initDatabase({
      dbFile: path.join(root, 'data', 'poshak.db'),
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir: path.join(root, 'backups'),
      appVersion: '0.3.0',
    });
    await seedDefaultSettings(conn.prisma);

    const cats = await listCategories(conn.prisma);
    const design = await createDesign(conn.prisma, imagesDir, {
      designCode: 'PUR-01',
      name: 'Bridal Embroidered Suit',
      categoryId: cats[0].id,
    });
    const sizeS = await createSize(conn.prisma, { name: 'Small', code: 'S', sortOrder: 1 });
    const sizeM = await createSize(conn.prisma, { name: 'Medium', code: 'M', sortOrder: 2 });
    const colorGold = await createColor(conn.prisma, { name: 'Gold', code: 'GLD' });

    const v1 = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeS.id,
      colorId: colorGold.id,
      sellingPricePkr: '8500',
    });
    const v2 = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeM.id,
      colorId: colorGold.id,
      sellingPricePkr: '9000',
    });

    return { ...conn, v1, v2 };
  }

  it('manages suppliers with duplicate-name protection, cursor pagination, archive restrictions, and delete protection', async () => {
    const { prisma, sqliteDb, v1 } = await setupEnv();

    const s1 = await createSupplier(prisma, { name: 'Al-Karam Wholesale', phone: '03001112223' }, ACTOR);
    const s2 = await createSupplier(prisma, { name: 'Bareeze Traders', phone: '03219998887' }, ACTOR);

    // Case-insensitive trimmed duplicate blocked
    await expect(
      createSupplier(prisma, { name: '  al-karam wholesale  ' }, ACTOR),
    ).rejects.toMatchObject({ code: 'DUPLICATE_SUPPLIER' });

    // Cursor pagination & search
    const p1 = await listSuppliers(prisma, { limit: 1 });
    expect(p1.items).toHaveLength(1);
    expect(p1.items[0].name).toBe('Al-Karam Wholesale');
    expect(p1.nextCursor).not.toBeNull();

    const p2 = await listSuppliers(prisma, { limit: 1, cursor: p1.nextCursor });
    expect(p2.items).toHaveLength(1);
    expect(p2.items[0].id).toBe(s2.id);

    // Create draft invoice for s1, then verify DB RESTRICT prevents deleting s1
    await createPurchaseDraft(
      prisma,
      {
        supplierId: s1.id,
        items: [{ variantId: v1.id, quantity: 2, unitCostPkr: '4000' }],
      },
      ACTOR,
    );
    expect(() =>
      sqliteDb.prepare('DELETE FROM "Supplier" WHERE "id" = ?').run(s1.id),
    ).toThrow(/FOREIGN KEY constraint failed/i);

    // Archive s2 -> cannot be selected for new purchase invoice
    await updateSupplier(prisma, { id: s2.id, isActive: false }, ACTOR);
    await expect(
      createPurchaseDraft(
        prisma,
        {
          supplierId: s2.id,
          items: [{ variantId: v1.id, quantity: 1, unitCostPkr: '4000' }],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'SUPPLIER_ARCHIVED' });

    const detail = await getSupplier(prisma, { id: s1.id });
    expect(detail.recentInvoices).toHaveLength(1);
  });

  it('allocates invoice-level discount deterministically in BigInt paisa and splits remainder batches cleanly', async () => {
    // Pure math check: 3 items of 10000 paisa each, 100 paisa invoice discount -> 33, 33, 34
    const alloc = allocateInvoiceDiscountDeterministically(
      [
        { id: 'a', sortOrder: 0, lineTotalPaisa: 10000n },
        { id: 'b', sortOrder: 1, lineTotalPaisa: 10000n },
        { id: 'c', sortOrder: 2, lineTotalPaisa: 10000n },
      ],
      100n,
    );
    expect(alloc.get('a')).toBe(34n);
    expect(alloc.get('b')).toBe(33n);
    expect(alloc.get('c')).toBe(33n);

    // Split 1000 paisa across 3 units -> 2 units @ 333, 1 unit @ 334 (exact total = 1000)
    const lots = splitItemCostIntoBatches(3, 1000n);
    expect(lots).toEqual([
      { quantity: 2, costPerUnitPaisa: 333n, allocatedCostPaisa: 666n },
      { quantity: 1, costPerUnitPaisa: 334n, allocatedCostPaisa: 334n },
    ]);

    const { prisma, v1, v2 } = await setupEnv();
    const supplier = await createSupplier(prisma, { name: 'Chiniot Looms' }, ACTOR);

    // Create draft -> edit -> verify zero stock impact while DRAFT
    const draft = await createPurchaseDraft(
      prisma,
      {
        supplierId: supplier.id,
        supplierInvoiceNo: 'CH-901',
        invoiceDiscountPkr: '1', // 100 paisa
        items: [
          { variantId: v1.id, quantity: 3, unitCostPkr: '100', discountPkr: '0' }, // 30000 paisa
          { variantId: v2.id, quantity: 3, unitCostPkr: '100', discountPkr: '0' }, // 30000 paisa
        ],
      },
      ACTOR,
    );
    expect(draft.status).toBe('DRAFT');
    expect(draft.invoiceNo).toBeNull();
    expect(draft.paidPaisa).toBe('0');
    expect(draft.paymentStatus).toBe('UNPAID');

    // Stock is still 0 while DRAFT
    const invBefore = await listInventory(prisma, { search: v1.sku });
    expect(invBefore.items[0].availableQty).toBe(0);

    // Confirm invoice -> allocates PUR-000001, creates StockBatch + STOCK_RECEIVED + PurchaseInvoiceItemBatch
    const confirmed = await confirmPurchaseInvoice(prisma, { id: draft.id }, ACTOR);
    expect(confirmed.status).toBe('CONFIRMED');
    expect(confirmed.invoiceNo).toBe('PUR-000001');
    expect(confirmed.grandTotalPaisa).toBe('59900'); // 60000 - 100

    // Verify exact batch allocation reconciliation: SUM(allocatedCostPaisa) === grandTotalPaisa
    const allAllocations = confirmed.items.flatMap((i: { batchAllocations: Array<{ allocatedQuantity: number; allocatedCostPaisa: string }> }) => i.batchAllocations);
    const totalAllocQty = allAllocations.reduce((s: number, a: { allocatedQuantity: number }) => s + a.allocatedQuantity, 0);
    const totalAllocCost = allAllocations.reduce((s: bigint, a: { allocatedCostPaisa: string }) => s + BigInt(a.allocatedCostPaisa), 0n);
    expect(totalAllocQty).toBe(6);
    expect(totalAllocCost).toBe(59900n);

    // Double confirmation blocked
    await expect(confirmPurchaseInvoice(prisma, { id: draft.id }, ACTOR)).rejects.toMatchObject({
      code: 'INVOICE_ALREADY_CONFIRMED',
    });

    // Editing or deleting confirmed invoice blocked
    await expect(
      updatePurchaseDraft(
        prisma,
        {
          id: draft.id,
          supplierId: supplier.id,
          items: [{ variantId: v1.id, quantity: 1, unitCostPkr: '100' }],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'INVOICE_NOT_DRAFT' });

    await expect(deletePurchaseDraft(prisma, { id: draft.id }, ACTOR)).rejects.toMatchObject({
      code: 'INVOICE_NOT_DRAFT',
    });

    expect((await verifyStockIntegrity(prisma)).ok).toBe(true);
  });

  it('enforces draft deletion, confirmation rollback on archived variant, and purchase void restrictions', async () => {
    const { prisma, v1, v2 } = await setupEnv();
    const supplier = await createSupplier(prisma, { name: 'Multan Embroidery' }, ACTOR);

    // Draft deletion works and leaves zero stock
    const tempDraft = await createPurchaseDraft(
      prisma,
      {
        supplierId: supplier.id,
        items: [{ variantId: v1.id, quantity: 2, unitCostPkr: '2000' }],
      },
      ACTOR,
    );
    await deletePurchaseDraft(prisma, { id: tempDraft.id }, ACTOR);
    expect((await listPurchaseInvoices(prisma)).items).toHaveLength(0);

    // Confirmation rollback when v2 is archived after draft creation
    const rollbackDraft = await createPurchaseDraft(
      prisma,
      {
        supplierId: supplier.id,
        supplierInvoiceNo: 'MLT-10',
        items: [
          { variantId: v1.id, quantity: 4, unitCostPkr: '3000' },
          { variantId: v2.id, quantity: 2, unitCostPkr: '3500' },
        ],
      },
      ACTOR,
    );
    await updateVariant(prisma, { id: v2.id, isActive: false });

    await expect(confirmPurchaseInvoice(prisma, { id: rollbackDraft.id }, ACTOR)).rejects.toMatchObject({
      code: 'VARIANT_ARCHIVED',
    });

    // v1 stock must remain 0 (complete rollback) and invoice remains DRAFT
    expect((await listInventory(prisma, { search: v1.sku })).items[0].availableQty).toBe(0);
    expect((await getPurchaseInvoice(prisma, { id: rollbackDraft.id })).status).toBe('DRAFT');

    // Clean invoice confirm + void while untouched
    const cleanDraft = await createPurchaseDraft(
      prisma,
      {
        supplierId: supplier.id,
        supplierInvoiceNo: 'MLT-11',
        items: [{ variantId: v1.id, quantity: 5, unitCostPkr: '3000' }],
      },
      ACTOR,
    );
    const confirmed1 = await confirmPurchaseInvoice(prisma, { id: cleanDraft.id }, ACTOR);

    const voided = await voidPurchaseInvoice(
      prisma,
      { id: confirmed1.id, reason: 'Wrong supplier bill entered' },
      ACTOR,
    );
    expect(voided.status).toBe('VOIDED');
    expect((await listInventory(prisma, { search: v1.sku })).items[0].availableQty).toBe(0);
    expect((await verifyStockIntegrity(prisma)).ok).toBe(true);

    // Reusing supplierInvoiceNo 'MLT-11' is now allowed because previous one was VOIDED
    const reentered = await createPurchaseDraft(
      prisma,
      {
        supplierId: supplier.id,
        supplierInvoiceNo: 'MLT-11',
        items: [{ variantId: v1.id, quantity: 5, unitCostPkr: '3000' }],
      },
      ACTOR,
    );
    const confirmed2 = await confirmPurchaseInvoice(prisma, { id: reentered.id }, ACTOR);
    expect(confirmed2.invoiceNo).toBe('PUR-000002');

    // Consume 1 unit via FIFO -> voiding confirmed2 must now be blocked
    await prisma.$transaction((tx: unknown) =>
      consumeStockFifo(tx, {
        variantId: v1.id,
        quantity: 1,
        movementType: 'STOCK_OUT',
        reason: 'Sold 1 pc',
        actor: ACTOR,
      }),
    );

    await expect(
      voidPurchaseInvoice(prisma, { id: confirmed2.id, reason: 'Try void after sale' }, ACTOR),
    ).rejects.toMatchObject({ code: 'CANNOT_VOID_CONSUMED_PURCHASE' });

    // Audit history contains supplier + purchase actions
    const audits = await prisma.auditLog.findMany({
      where: { entityType: { in: ['Supplier', 'PurchaseInvoice'] } },
    });
    expect(audits.length).toBeGreaterThanOrEqual(6);
  });
});
