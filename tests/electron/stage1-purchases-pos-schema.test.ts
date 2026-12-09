import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { initDatabase, closeDatabase } = require('../../electron/db/client.cjs');
const { createVerifiedBackup, verifyDatabaseFile } = require('../../electron/db/backup.cjs');
const { seedDefaultSettings } = require('../../electron/db/seed.cjs');
const {
  listCategories,
  createSize,
  createColor,
} = require('../../electron/services/catalog.service.cjs');
const { createDesign } = require('../../electron/services/designs.service.cjs');
const { createVariant } = require('../../electron/services/variants.service.cjs');
const { receiveStock } = require('../../electron/services/inventory.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');

describe('Stage 1 — Phase 3A + 3B schema, migration, backup, constraints & triggers', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('creates pre-migration backup, applies migration cleanly, preserves FK integrity, and enforces triggers/constraints', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-stage1-'));
    tempDirs.push(root);
    const dbFile = path.join(root, 'data', 'poshak.db');
    const backupsDir = path.join(root, 'backups');
    const imagesDir = path.join(root, 'images');
    fs.mkdirSync(imagesDir, { recursive: true });
    fs.mkdirSync(backupsDir, { recursive: true });

    // 1. Initialize database and seed Phase 2A-2D data
    const conn = await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.3.0-stage1',
    });
    await seedDefaultSettings(conn.prisma);

    // Verify pre-migration backup capability using existing backup system
    const preBackupPath = path.join(backupsDir, 'pre-stage1-verified.db');
    await createVerifiedBackup(conn.sqliteDb, preBackupPath);
    expect(verifyDatabaseFile(preBackupPath)).toBe(true);

    // 2. Verify DocumentSequence seeded idempotently
    const seqs = await conn.prisma.documentSequence.findMany({ orderBy: { name: 'asc' } });
    expect(seqs).toEqual(
      expect.arrayContaining([
        { name: 'PURCHASE_INVOICE', nextValue: 0 },
        { name: 'SALE_INVOICE', nextValue: 0 },
      ]),
    );

    // 3. Verify PRAGMA foreign_key_check is clean
    const fkErrors = conn.sqliteDb.pragma('foreign_key_check');
    expect(fkErrors).toEqual([]);

    // 4. Create catalog + variant + stock batch to test relational constraints & triggers
    const cats = await listCategories(conn.prisma);
    const design = await createDesign(conn.prisma, imagesDir, {
      designCode: 'STG-01',
      name: 'Stage 1 Suit',
      categoryId: cats[0].id,
    });
    const size = await createSize(conn.prisma, { name: 'Large', code: 'L', sortOrder: 1 });
    const color = await createColor(conn.prisma, { name: 'Navy', code: 'NVY' });
    const variant = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: size.id,
      colorId: color.id,
      sellingPricePkr: '6000',
    });
    const rec = await receiveStock(
      conn.prisma,
      { variantId: variant.id, quantity: 3, costPerUnitPkr: '3500' },
      { actorId: 'owner_1', actorName: 'owner@poshak.pk' },
    );

    // 5. Verify Supplier & PurchaseInvoice constraints/triggers
    const supplier = await conn.prisma.supplier.create({
      data: { name: 'Lahore Wholesale Mart' },
    });

    // Case-insensitive duplicate supplier blocked
    await expect(
      conn.prisma.supplier.create({ data: { name: '  lahore wholesale mart  ' } }),
    ).rejects.toThrow();

    // Confirmed invoice requires non-null invoiceNo and paidPaisa = 0 / UNPAID
    expect(() =>
      conn.sqliteDb
        .prepare(
          `INSERT INTO "PurchaseInvoice" ("id","invoiceNo","supplierId","invoiceDate","status","subtotalPaisa","itemDiscountTotalPaisa","invoiceDiscountPaisa","grandTotalPaisa","paidPaisa","paymentStatus","confirmedAt","actorId","actorName","updatedAt")
           VALUES ('pi_bad', NULL, ?, 1700000000000, 'CONFIRMED', 1000, 0, 0, 1000, 0, 'UNPAID', 1700000000000, 'a', 'b', 1700000000000)`,
        )
        .run(supplier.id),
    ).toThrow(/CHECK constraint failed/i);

    const pi = await conn.prisma.purchaseInvoice.create({
      data: {
        supplierId: supplier.id,
        invoiceDate: new Date(),
        status: 'DRAFT',
        subtotalPaisa: 350000n,
        itemDiscountTotalPaisa: 0n,
        invoiceDiscountPaisa: 0n,
        grandTotalPaisa: 350000n,
        actorId: 'owner_1',
        actorName: 'owner@poshak.pk',
      },
    });
    expect(pi.invoiceNo).toBeNull();

    const pii = await conn.prisma.purchaseInvoiceItem.create({
      data: {
        purchaseInvoiceId: pi.id,
        variantId: variant.id,
        sortOrder: 0,
        quantity: 1,
        unitCostPaisa: 350000n,
        discountPaisa: 0n,
        lineTotalPaisa: 350000n,
      },
    });

    // Insert batch allocation while DRAFT, then confirm
    await conn.prisma.purchaseInvoiceItemBatch.create({
      data: {
        purchaseInvoiceItemId: pii.id,
        stockBatchId: rec.batch.id,
        allocatedQuantity: 1,
        allocatedCostPaisa: 350000n,
      },
    });

    conn.sqliteDb
      .prepare(
        `UPDATE "PurchaseInvoice" SET "status" = 'CONFIRMED', "invoiceNo" = 'PUR-000001', "confirmedAt" = 1700000000000 WHERE "id" = ?`,
      )
      .run(pi.id);

    // Editing grandTotalPaisa on CONFIRMED invoice blocked by trigger
    expect(() =>
      conn.sqliteDb
        .prepare('UPDATE "PurchaseInvoice" SET "grandTotalPaisa" = 999 WHERE "id" = ?')
        .run(pi.id),
    ).toThrow(/Confirmed purchase invoices cannot be modified/i);

    // Deleting CONFIRMED invoice blocked by trigger
    expect(() =>
      conn.sqliteDb.prepare('DELETE FROM "PurchaseInvoice" WHERE "id" = ?').run(pi.id),
    ).toThrow(/Only DRAFT purchase invoices can be deleted/i);

    // Restricted VOID transition succeeds only with voidReason + voidedAt and immutable totals
    conn.sqliteDb
      .prepare(
        `UPDATE "PurchaseInvoice" SET "status" = 'VOIDED', "voidReason" = 'Entry error', "voidedAt" = 1700000005000 WHERE "id" = ?`,
      )
      .run(pi.id);

    // VOIDED invoice is completely immutable
    expect(() =>
      conn.sqliteDb
        .prepare('UPDATE "PurchaseInvoice" SET "voidReason" = \'Changed\' WHERE "id" = ?')
        .run(pi.id),
    ).toThrow(/Voided purchase invoices are immutable/i);

    // 6. Verify Sale & SalePayment immutability triggers
    const sale = await conn.prisma.sale.create({
      data: {
        invoiceNo: 'POS-000001',
        status: 'COMPLETED',
        subtotalPaisa: 600000n,
        itemDiscountTotalPaisa: 0n,
        invoiceDiscountPaisa: 0n,
        grandTotalPaisa: 600000n,
        knownCogsPaisa: 350000n,
        unknownCostUnits: 0,
        actorId: 'owner_1',
        actorName: 'owner@poshak.pk',
      },
    });

    expect(() =>
      conn.sqliteDb.prepare('UPDATE "Sale" SET "grandTotalPaisa" = 0 WHERE "id" = ?').run(sale.id),
    ).toThrow(/immutable/i);
    expect(() =>
      conn.sqliteDb.prepare('DELETE FROM "Sale" WHERE "id" = ?').run(sale.id),
    ).toThrow(/cannot be deleted/i);

    expect(conn.sqliteDb.pragma('foreign_key_check')).toEqual([]);
  });
});
