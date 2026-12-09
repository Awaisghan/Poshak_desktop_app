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
  generateInternalBarcode,
  deactivateBarcode,
} = require('../../electron/services/barcodes.service.cjs');
const {
  receiveStock,
  verifyStockIntegrity,
} = require('../../electron/services/inventory.service.cjs');
const {
  consolidateCartItems,
  createSale,
  posLookupBarcode,
  listSales,
} = require('../../electron/services/sales.service.cjs');
const {
  buildReceiptHtml,
  printSaleReceipt,
} = require('../../electron/services/receipt.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');
const ACTOR = { actorId: 'owner_1', actorName: 'owner@poshak.pk' };

describe('Stage 3 — POS Sales, FIFO Checkout & Receipt Printing (Phase 3B Backend)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  async function setupPosEnv() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-p3b-'));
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
      designCode: 'POS-01',
      name: 'Festive Lawn Suit',
      categoryId: cats[0].id,
    });
    const sizeS = await createSize(conn.prisma, { name: 'Small', code: 'S', sortOrder: 1 });
    const sizeM = await createSize(conn.prisma, { name: 'Medium', code: 'M', sortOrder: 2 });
    const colorBlue = await createColor(conn.prisma, { name: 'Royal Blue', code: 'BLU' });

    const v1 = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeS.id,
      colorId: colorBlue.id,
      sellingPricePkr: '5000',
    });
    const v2 = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeM.id,
      colorId: colorBlue.id,
      sellingPricePkr: '6000',
    });

    const b1 = await generateInternalBarcode(conn.prisma, { variantId: v1.id });
    const b2 = await generateInternalBarcode(conn.prisma, { variantId: v2.id });

    return { ...conn, v1, v2, b1, b2 };
  }

  it('resolves barcodes with live stock and blocks unknown, deactivated, and archived items', async () => {
    const { prisma, v1, v2, b1, b2 } = await setupPosEnv();
    await receiveStock(prisma, { variantId: v1.id, quantity: 4, costPerUnitPkr: '3000' }, ACTOR);

    const found = await posLookupBarcode(prisma, { code: b1.code });
    expect(found.status).toBe('FOUND_ACTIVE');
    expect(found.availableQty).toBe(4);

    const unknown = await posLookupBarcode(prisma, { code: 'PSK999999999' });
    expect(unknown.status).toBe('UNKNOWN_BARCODE');
    expect(unknown.availableQty).toBe(0);

    const b1Alt = await generateInternalBarcode(prisma, { variantId: v1.id, makePrimary: true });
    await deactivateBarcode(prisma, { barcodeId: b1.id, reason: 'Damaged tag' });
    const deactivated = await posLookupBarcode(prisma, { code: b1.code });
    expect(deactivated.status).toBe('BARCODE_DEACTIVATED');
    expect((await posLookupBarcode(prisma, { code: b1Alt.code })).status).toBe('FOUND_ACTIVE');

    await updateVariant(prisma, { id: v2.id, isActive: false });
    const archived = await posLookupBarcode(prisma, { code: b2.code });
    expect(archived.status).toBe('VARIANT_ARCHIVED');
  });

  it('consolidates duplicate cart items, allocates invoice discounts, tracks FIFO KNOWN/UNKNOWN COGS, and computes cash change', async () => {
    const { prisma, v1, v2 } = await setupPosEnv();

    // v1 stock: 2 @ 2500 (KNOWN), 2 @ UNKNOWN, 2 @ 3000 (KNOWN) -> total 6
    await receiveStock(prisma, { variantId: v1.id, quantity: 2, costPerUnitPkr: '2500' }, ACTOR);
    await receiveStock(prisma, { variantId: v1.id, quantity: 2, costUnknown: true }, ACTOR);
    await receiveStock(prisma, { variantId: v1.id, quantity: 2, costPerUnitPkr: '3000' }, ACTOR);
    // v2 stock: 2 @ 3500
    await receiveStock(prisma, { variantId: v2.id, quantity: 2, costPerUnitPkr: '3500' }, ACTOR);

    // Update v1 authoritative selling price from 5000 -> 5200 before checkout
    await updateVariant(prisma, { id: v1.id, sellingPricePkr: '5200' });

    const consolidated = consolidateCartItems([
      { variantId: v1.id, quantity: 2, discountPkr: '100' },
      { variantId: v1.id, quantity: 3, discountPkr: '150' },
    ]);
    expect(consolidated).toHaveLength(1);
    expect(consolidated[0].quantity).toBe(5);
    expect(consolidated[0].discountPaisa).toBe(25000n);

    // Checkout with duplicate v1 rows + v2 + invoice discount 100 PKR
    const res = await createSale(
      prisma,
      {
        clientRequestId: 'pos-req-1',
        invoiceDiscountPkr: '100',
        amountReceivedPkr: '32,000',
        items: [
          { variantId: v1.id, quantity: 2, discountPkr: '100' },
          { variantId: v2.id, quantity: 1, discountPkr: '0' },
          { variantId: v1.id, quantity: 3, discountPkr: '150' },
        ],
      },
      ACTOR,
    );

    expect(res.idempotentReplay).toBe(false);
    const sale = res.sale;
    expect(sale.invoiceNo).toBe('POS-000001');
    expect(sale.items).toHaveLength(2); // Consolidated v1 (qty 5) + v2 (qty 1)

    // v1: 5 * 5200 = 26,000 - 250 item disc = 25,750
    // v2: 1 * 6000 = 6,000
    // subtotal = 31,750; invoice disc = 100; grandTotal = 31,650
    expect(sale.subtotalPaisa).toBe('3175000');
    expect(sale.itemDiscountTotalPaisa).toBe('25000');
    expect(sale.invoiceDiscountPaisa).toBe('10000');
    expect(sale.grandTotalPaisa).toBe('3165000');

    // Exact SaleItem invoice discount reconciliation
    const sumFinalNet = sale.items.reduce((s: bigint, i: { finalLineNetPaisa: string }) => s + BigInt(i.finalLineNetPaisa), 0n);
    expect(sumFinalNet).toBe(BigInt(sale.grandTotalPaisa));

    // FIFO COGS: v1 took 2@2500 + 2@UNKNOWN + 1@3000 = 8,000 KNOWN + 2 UNKNOWN; v2 took 1@3500 = 3,500 KNOWN
    expect(sale.knownCogsPaisa).toBe('1150000');
    expect(sale.unknownCostUnits).toBe(2);

    // Cash payment & change: 32,000 - 31,650 = 350 PKR (35000 paisa)
    expect(sale.payments[0].amountDuePaisa).toBe('3165000');
    expect(sale.payments[0].amountReceivedPaisa).toBe('3200000');
    expect(sale.payments[0].changeReturnedPaisa).toBe('35000');

    // StockMovements reference exact Sale ID
    const movements = await prisma.stockMovement.findMany({
      where: { referenceType: 'SALE', referenceId: sale.id },
    });
    expect(movements).toHaveLength(4); // 3 slices for v1 + 1 slice for v2
    expect((await verifyStockIntegrity(prisma)).ok).toBe(true);
  });

  it('enforces idempotent replay, rejects key reuse with different payload, rolls back on insufficient stock, and prevents concurrent oversell', async () => {
    const { prisma, v1, v2 } = await setupPosEnv();
    await receiveStock(prisma, { variantId: v1.id, quantity: 3, costPerUnitPkr: '2500' }, ACTOR);
    await receiveStock(prisma, { variantId: v2.id, quantity: 1, costPerUnitPkr: '3000' }, ACTOR);

    // 1. Insufficient payment rejected
    await expect(
      createSale(
        prisma,
        {
          amountReceivedPkr: '4000',
          items: [{ variantId: v1.id, quantity: 1 }],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PAYMENT' });

    // 2. Insufficient stock on item #2 rolls back item #1 completely
    await expect(
      createSale(
        prisma,
        {
          amountReceivedPkr: '25000',
          items: [
            { variantId: v1.id, quantity: 2 },
            { variantId: v2.id, quantity: 2 }, // only 1 available!
          ],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });

    expect((await listSales(prisma)).items).toHaveLength(0);
    expect((await verifyStockIntegrity(prisma)).globalBatchRemaining).toBe(4);

    // 3. Idempotent replay returns same Sale without deducting stock again
    const payload = {
      clientRequestId: 'idem-key-1',
      amountReceivedPkr: '6000',
      items: [{ variantId: v1.id, quantity: 1 }],
    };
    const first = await createSale(prisma, payload, ACTOR);
    const replay = await createSale(prisma, payload, ACTOR);
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.sale.id).toBe(first.sale.id);
    expect(replay.sale.invoiceNo).toBe(first.sale.invoiceNo);
    expect((await verifyStockIntegrity(prisma)).globalBatchRemaining).toBe(3);

    // Same clientRequestId with different payload -> IDEMPOTENCY_KEY_REUSE
    await expect(
      createSale(
        prisma,
        {
          clientRequestId: 'idem-key-1',
          amountReceivedPkr: '12000',
          items: [{ variantId: v1.id, quantity: 2 }],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSE' });

    // 4. Concurrent checkouts against remaining 2 units of v1: only 1 can succeed
    const results = await Promise.allSettled([
      createSale(prisma, { clientRequestId: 'conc-1', amountReceivedPkr: '10000', items: [{ variantId: v1.id, quantity: 2 }] }, ACTOR),
      createSale(prisma, { clientRequestId: 'conc-2', amountReceivedPkr: '10000', items: [{ variantId: v1.id, quantity: 2 }] }, ACTOR),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((await verifyStockIntegrity(prisma)).ok).toBe(true);
  });

  it('renders 58mm/80mm receipts and handles print success, cancellation, failure, and read-only reprinting', async () => {
    const { prisma, v1 } = await setupPosEnv();
    await receiveStock(prisma, { variantId: v1.id, quantity: 5, costPerUnitPkr: '2500' }, ACTOR);

    const { sale } = await createSale(
      prisma,
      {
        clientRequestId: 'print-test-sale',
        amountReceivedPkr: '6000',
        items: [{ variantId: v1.id, quantity: 1 }],
      },
      ACTOR,
    );

    const html58 = buildReceiptHtml({
      sale,
      settings: { 'shop.name': 'POSHAK', 'receipt.footer': 'Thanks!' },
      paperWidthMm: 58,
      isReprint: true,
    });
    expect(html58).toContain('size: 58mm auto;');
    expect(html58).toContain('*** REPRINT ***');
    expect(html58).toContain(sale.invoiceNo);

    // 1. Printer unavailable does not roll back sale
    await expect(
      printSaleReceipt(
        prisma,
        { saleId: sale.id },
        {
          getPrintersAsync: async () => [],
          createWindow: () => {
            throw new Error('no window');
          },
        },
      ),
    ).rejects.toMatchObject({ code: 'PRINTER_UNAVAILABLE' });

    // 2. Cancelled print dialog ("Print job canceled")
    let closed = 0;
    const cancelRes = await printSaleReceipt(
      prisma,
      { saleId: sale.id, paperWidthMm: 80 },
      {
        getPrintersAsync: async () => [{ name: 'EPSON-TM80', isDefault: true }],
        createWindow: () => ({
          isDestroyed: () => false,
          close: () => {
            closed += 1;
          },
          loadURL: async () => {},
          webContents: {
            print: (_opts: unknown, cb: (ok: boolean, reason: string) => void) => cb(false, 'Print job canceled'),
          },
        }),
      },
    );
    expect(cancelRes.status).toBe('CANCELLED');
    expect(closed).toBe(1);

    // 3. Reprint succeeds without creating any extra Sale, SalePayment, or StockMovement
    const printRes = await printSaleReceipt(
      prisma,
      { saleId: sale.id, isReprint: true },
      {
        getPrintersAsync: async () => [{ name: 'EPSON-TM80', isDefault: true }],
        createWindow: () => ({
          isDestroyed: () => false,
          close: () => {
            closed += 1;
          },
          loadURL: async () => {},
          webContents: {
            print: (_opts: unknown, cb: (ok: boolean, reason: string) => void) => cb(true, ''),
          },
        }),
      },
    );
    expect(printRes.status).toBe('PRINTED');
    expect(printRes.isReprint).toBe(true);
    expect(closed).toBe(2);

    expect(await prisma.sale.count()).toBe(1);
    expect(await prisma.salePayment.count()).toBe(1);
    expect(await prisma.stockMovement.count()).toBe(2); // 1 STOCK_RECEIVED + 1 STOCK_OUT
  });
});
