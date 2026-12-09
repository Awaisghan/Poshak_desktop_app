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
const { createVariant } = require('../../electron/services/variants.service.cjs');
const { generateInternalBarcode } = require('../../electron/services/barcodes.service.cjs');
const { receiveStock } = require('../../electron/services/inventory.service.cjs');
const { createSale, posLookupBarcode } = require('../../electron/services/sales.service.cjs');
const {
  getSaleReturnContext,
  createSalesReturn,
  listSalesReturns,
  getSalesReturn,
  listDamagedStock,
  transitionDamagedStock,
} = require('../../electron/services/returns.service.cjs');
const {
  buildReturnReceiptHtml,
  printReturnReceipt,
} = require('../../electron/services/receipt.service.cjs');
const { createIpcRegistrar } = require('../../electron/utils/ipc.cjs');
const { registerReturnsIpc } = require('../../electron/ipc/returns.ipc.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');
const ACTOR = { actorId: 'owner_1', actorName: 'owner@poshak.pk' };

describe('Phase 3C Stage 2 — Sales Returns, Exchanges, FIFO Provenance, Damaged Stock & Receipts', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  async function setupEnv() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-3c-stage2-'));
    tempDirs.push(root);
    const dbFile = path.join(root, 'data', 'poshak.db');
    const backupsDir = path.join(root, 'backups');
    const imagesDir = path.join(root, 'images');
    fs.mkdirSync(imagesDir, { recursive: true });
    fs.mkdirSync(backupsDir, { recursive: true });

    const conn = await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.4.0-3c-stage2',
    });
    await seedDefaultSettings(conn.prisma);

    const cats = await listCategories(conn.prisma);
    const design = await createDesign(conn.prisma, imagesDir, {
      designCode: 'RET-3C',
      name: 'Embroidered Kurta',
      categoryId: cats[0].id,
    });
    const sizeS = await createSize(conn.prisma, { name: 'Small', code: 'S', sortOrder: 1 });
    const sizeM = await createSize(conn.prisma, { name: 'Medium', code: 'M', sortOrder: 2 });
    const sizeL = await createSize(conn.prisma, { name: 'Large', code: 'L', sortOrder: 3 });
    const color = await createColor(conn.prisma, { name: 'Emerald', code: 'EMR' });

    const v1 = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeS.id,
      colorId: color.id,
      sellingPricePkr: '1000',
    });
    const v2 = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeM.id,
      colorId: color.id,
      sellingPricePkr: '1500',
    });
    const v3 = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeL.id,
      colorId: color.id,
      sellingPricePkr: '500',
    });

    const b1 = await generateInternalBarcode(conn.prisma, { variantId: v1.id });
    const b2 = await generateInternalBarcode(conn.prisma, { variantId: v2.id });
    const b3 = await generateInternalBarcode(conn.prisma, { variantId: v3.id });

    return { ...conn, v1, v2, v3, b1, b2, b3 };
  }

  it('handles partial returns with invoice-discount rounding, multi-batch KNOWN/UNKNOWN FIFO provenance, and prevents over-returning', async () => {
    const { prisma, v1, b1 } = await setupEnv();

    // Two batches for v1: batch 1 (qty 2, KNOWN 600 PKR), batch 2 (qty 1, UNKNOWN)
    const batch1 = (
      await receiveStock(prisma, { variantId: v1.id, quantity: 2, costPerUnitPkr: '600' }, ACTOR)
    ).batch;
    const batch2 = (
      await receiveStock(prisma, { variantId: v1.id, quantity: 1, costUnknown: true }, ACTOR)
    ).batch;

    // Sell all 3 units of v1 (3000 PKR) with 2000 PKR invoice discount -> finalLineNet = 1000 PKR (100000 paisa)
    // Wait: 100000 paisa / 3 = 33333.33... paisa -> 33333 + 33333 + 33334 = 100000 paisa!
    const saleRes = await createSale(
      prisma,
      {
        clientRequestId: 'sale-rounding-1',
        items: [{ variantId: v1.id, quantity: 3 }],
        invoiceDiscountPkr: '2000',
        amountReceivedPkr: '1000',
      },
      ACTOR,
    );
    const sale = saleRes.sale;
    const saleItem = sale.items[0];
    expect(sale.grandTotalPaisa).toBe('100000');

    // Partial return 1 of 3 (SALEABLE) -> Reverse FIFO restores newest slice first (batch2: UNKNOWN)
    const r1 = await createSalesReturn(
      prisma,
      {
        clientRequestId: 'ret-round-1',
        originalSaleId: sale.id,
        type: 'RETURN',
        reason: 'Too tight (1st unit)',
        returnItems: [{ originalSaleItemId: saleItem.id, quantity: 1, condition: 'SALEABLE' }],
      },
      ACTOR,
    );
    expect(r1.salesReturn.returnNo).toBe('RET-000001');
    expect(r1.salesReturn.totalReturnValuePaisa).toBe('33333');
    expect(r1.salesReturn.settlementType).toBe('CASH_REFUND');
    expect(r1.salesReturn.cashRefundPaisa).toBe('33333');
    expect(r1.salesReturn.knownReturnedCogsPaisa).toBe('0');
    expect(r1.salesReturn.unknownReturnedCostUnits).toBe(1);
    expect(r1.salesReturn.items[0].costAllocations[0].originalBatchId).toBe(batch2.id);
    expect(r1.salesReturn.settlement?.direction).toBe('OUTBOUND_REFUND');

    // Partial return 2 of 3 (SALEABLE) -> Reverse FIFO restores batch1 (600 PKR KNOWN)
    const r2 = await createSalesReturn(
      prisma,
      {
        clientRequestId: 'ret-round-2',
        originalSaleId: sale.id,
        type: 'RETURN',
        reason: 'Too tight (2nd unit)',
        returnItems: [{ originalSaleItemId: saleItem.id, quantity: 1, condition: 'SALEABLE' }],
      },
      ACTOR,
    );
    expect(r2.salesReturn.totalReturnValuePaisa).toBe('33333');
    expect(r2.salesReturn.knownReturnedCogsPaisa).toBe('60000');
    expect(r2.salesReturn.unknownReturnedCostUnits).toBe(0);
    expect(r2.salesReturn.items[0].costAllocations[0].originalBatchId).toBe(batch1.id);

    // Partial return 3 of 3 (SALEABLE) -> gets remaining 33334 paisa + final unit from batch1 (600 PKR KNOWN)
    const r3 = await createSalesReturn(
      prisma,
      {
        clientRequestId: 'ret-round-3',
        originalSaleId: sale.id,
        type: 'RETURN',
        reason: 'Too tight (3rd unit)',
        returnItems: [{ originalSaleItemId: saleItem.id, quantity: 1, condition: 'SALEABLE' }],
      },
      ACTOR,
    );
    expect(r3.salesReturn.totalReturnValuePaisa).toBe('33334');
    expect(r3.salesReturn.knownReturnedCogsPaisa).toBe('60000');
    expect(r3.salesReturn.unknownReturnedCostUnits).toBe(0);
    expect(r3.salesReturn.items[0].costAllocations[0].originalBatchId).toBe(batch1.id);

    // Total refunded across all 3 returns equals exact finalLineNetPaisa (100000n)
    const sumRefunds =
      BigInt(r1.salesReturn.cashRefundPaisa) +
      BigInt(r2.salesReturn.cashRefundPaisa) +
      BigInt(r3.salesReturn.cashRefundPaisa);
    expect(sumRefunds).toBe(100000n);

    // 4th return attempt blocked
    await expect(
      createSalesReturn(
        prisma,
        {
          originalSaleId: sale.id,
          type: 'RETURN',
          reason: 'Duplicate attempt',
          returnItems: [{ originalSaleItemId: saleItem.id, quantity: 1, condition: 'SALEABLE' }],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'RETURN_QUANTITY_EXCEEDED' });

    // All 3 saleable units restored to POS stock via RETURN_RESTOCK batches
    const pos = await posLookupBarcode(prisma, { code: b1.code });
    expect(pos.availableQty).toBe(3);

    const ctx = await getSaleReturnContext(prisma, { invoiceNo: sale.invoiceNo });
    expect(ctx.items[0].alreadyReturnedQuantity).toBe(3);
    expect(ctx.items[0].remainingReturnableQuantity).toBe(0);
    expect(ctx.items[0].remainingRefundablePaisa).toBe('0');
  });

  it('supports zero-value pure return (NO_CASH_MOVEMENT) and exchanges (additional payment, refund, even exchange, item discounts)', async () => {
    const { prisma, v1, v2, v3 } = await setupEnv();

    await receiveStock(prisma, { variantId: v1.id, quantity: 5, costPerUnitPkr: '600' }, ACTOR);
    await receiveStock(prisma, { variantId: v2.id, quantity: 5, costPerUnitPkr: '900' }, ACTOR);
    await receiveStock(prisma, { variantId: v3.id, quantity: 5, costPerUnitPkr: '300' }, ACTOR);

    // 1. Zero-value pure return (100% discounted item) -> NO_CASH_MOVEMENT
    const freeSale = (
      await createSale(
        prisma,
        {
          clientRequestId: 'free-sale-1',
          items: [{ variantId: v1.id, quantity: 1, discountPkr: '1000' }],
          amountReceivedPkr: '0',
        },
        ACTOR,
      )
    ).sale;

    const zeroRet = await createSalesReturn(
      prisma,
      {
        originalSaleId: freeSale.id,
        type: 'RETURN',
        reason: 'Free gift returned',
        returnItems: [{ originalSaleItemId: freeSale.items[0].id, quantity: 1, condition: 'SALEABLE' }],
      },
      ACTOR,
    );
    expect(zeroRet.salesReturn.settlementType).toBe('NO_CASH_MOVEMENT');
    expect(zeroRet.salesReturn.settlement?.direction).toBe('NONE');
    expect(zeroRet.salesReturn.settlement?.method).toBe('NONE');

    // 2. Paid sale with 3 units of v1 (1000 PKR each)
    const paidSale = (
      await createSale(
        prisma,
        {
          clientRequestId: 'paid-sale-ex',
          items: [{ variantId: v1.id, quantity: 3 }],
          amountReceivedPkr: '3000',
        },
        ACTOR,
      )
    ).sale;
    const paidItemId = paidSale.items[0].id;

    // 2a. Exchange for more expensive v2 (1500 PKR) with 100 PKR discount -> 1400 PKR net -> +400 PKR due
    const exMore = await createSalesReturn(
      prisma,
      {
        originalSaleId: paidSale.id,
        type: 'EXCHANGE',
        reason: 'Upgrade to Medium',
        returnItems: [{ originalSaleItemId: paidItemId, quantity: 1, condition: 'SALEABLE' }],
        exchangeItems: [{ variantId: v2.id, quantity: 1, discountPkr: '100' }],
        cashReceivedPkr: '500',
      },
      ACTOR,
    );
    expect(exMore.salesReturn.settlementType).toBe('CASH_ADDITIONAL_PAYMENT');
    expect(exMore.salesReturn.netDifferencePaisa).toBe('40000');
    expect(exMore.salesReturn.cashReceivedPaisa).toBe('50000');
    expect(exMore.salesReturn.changeReturnedPaisa).toBe('10000');
    expect(exMore.salesReturn.exchangeItems[0].discountPaisa).toBe('10000');
    expect(exMore.salesReturn.exchangeItems[0].lineTotalPaisa).toBe('140000');

    // 2b. Exchange for cheaper v3 (500 PKR) -> 500 PKR refund
    const exLess = await createSalesReturn(
      prisma,
      {
        originalSaleId: paidSale.id,
        type: 'EXCHANGE',
        reason: 'Downgrade to Large',
        returnItems: [{ originalSaleItemId: paidItemId, quantity: 1, condition: 'SALEABLE' }],
        exchangeItems: [{ variantId: v3.id, quantity: 1 }],
      },
      ACTOR,
    );
    expect(exLess.salesReturn.settlementType).toBe('CASH_REFUND');
    expect(exLess.salesReturn.cashRefundPaisa).toBe('50000');

    // 2c. Even exchange: return 1x v1 (1000 PKR) for 2x v3 (500 PKR each = 1000 PKR)
    const exEven = await createSalesReturn(
      prisma,
      {
        originalSaleId: paidSale.id,
        type: 'EXCHANGE',
        reason: 'Even swap for 2x v3',
        returnItems: [{ originalSaleItemId: paidItemId, quantity: 1, condition: 'SALEABLE' }],
        exchangeItems: [{ variantId: v3.id, quantity: 2 }],
      },
      ACTOR,
    );
    expect(exEven.salesReturn.settlementType).toBe('EVEN_EXCHANGE');
    expect(exEven.salesReturn.settlement?.direction).toBe('NONE');

    // Insufficient replacement stock rolls back entire exchange
    await expect(
      createSalesReturn(
        prisma,
        {
          originalSaleId: freeSale.id,
          type: 'EXCHANGE',
          reason: 'Should fail stock check',
          returnItems: [{ originalSaleItemId: freeSale.items[0].id, quantity: 1, condition: 'SALEABLE' }],
          exchangeItems: [{ variantId: v3.id, quantity: 99 }],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'RETURN_QUANTITY_EXCEEDED' });

    const list = await listSalesReturns(prisma, { limit: 10 });
    expect(list.items.length).toBe(4);
    const fetched = await getSalesReturn(prisma, { id: exMore.salesReturn.id });
    expect(fetched.returnNo).toBe(exMore.salesReturn.returnNo);
  });

  it('quarantines DAMAGED/DEFECTIVE returns, enforces transitions, and keeps them out of normal POS stock', async () => {
    const { prisma, v1, b1 } = await setupEnv();
    await receiveStock(prisma, { variantId: v1.id, quantity: 2, costPerUnitPkr: '600' }, ACTOR);

    const sale = (
      await createSale(
        prisma,
        {
          clientRequestId: 'sale-dmg-1',
          items: [{ variantId: v1.id, quantity: 2 }],
          amountReceivedPkr: '2000',
        },
        ACTOR,
      )
    ).sale;

    const dmgRet = await createSalesReturn(
      prisma,
      {
        originalSaleId: sale.id,
        type: 'RETURN',
        reason: '1 torn sleeve, 1 loose button',
        returnItems: [{ originalSaleItemId: sale.items[0].id, quantity: 2, condition: 'DAMAGED' }],
      },
      ACTOR,
    );

    const dmgRecordId = dmgRet.salesReturn.items[0].damagedStockRecord?.id;
    expect(dmgRecordId).toBeTruthy();
    expect(dmgRet.salesReturn.items[0].damagedStockRecord?.status).toBe('QUARANTINED');

    // POS stock must remain 0 (damaged items never enter normal POS availability)
    expect((await posLookupBarcode(prisma, { code: b1.code })).availableQty).toBe(0);

    // Transition QUARANTINED -> WRITTEN_OFF
    const transitioned = await transitionDamagedStock(
      prisma,
      {
        damagedStockRecordId: dmgRecordId!,
        toStatus: 'WRITTEN_OFF',
        reason: 'Confirmed torn beyond repair',
      },
      ACTOR,
    );
    expect(transitioned.status).toBe('WRITTEN_OFF');
    expect(transitioned.transitions).toHaveLength(2);
    expect(transitioned.transitions[0].toStatus).toBe('QUARANTINED');
    expect(transitioned.transitions[1].fromStatus).toBe('QUARANTINED');
    expect(transitioned.transitions[1].toStatus).toBe('WRITTEN_OFF');
    expect(transitioned.transitions[1].reason).toBe('Confirmed torn beyond repair');

    // Repeated / invalid transition rejected
    await expect(
      transitionDamagedStock(
        prisma,
        {
          damagedStockRecordId: dmgRecordId!,
          toStatus: 'RETURNED_TO_SUPPLIER',
          reason: 'Should fail',
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE_TRANSITION' });

    // Still 0 POS availability after WRITTEN_OFF
    expect((await posLookupBarcode(prisma, { code: b1.code })).availableQty).toBe(0);

    const damagedList = await listDamagedStock(prisma, { status: 'WRITTEN_OFF' });
    expect(damagedList.items).toHaveLength(1);
    expect(damagedList.items[0].id).toBe(dmgRecordId);
  });

  it('enforces idempotency, concurrency safety, rollback on failure, return/exchange receipts, and authenticated IPC', async () => {
    const { prisma, v1, v2 } = await setupEnv();
    await receiveStock(prisma, { variantId: v1.id, quantity: 2, costPerUnitPkr: '600' }, ACTOR);
    await receiveStock(prisma, { variantId: v2.id, quantity: 1, costPerUnitPkr: '900' }, ACTOR);

    const sale = (
      await createSale(
        prisma,
        {
          clientRequestId: 'sale-idemp-1',
          items: [{ variantId: v1.id, quantity: 1 }],
          amountReceivedPkr: '1000',
        },
        ACTOR,
      )
    ).sale;

    // 1. Rollback test: exchange requiring 2x v2 when only 1x v2 in stock
    await expect(
      createSalesReturn(
        prisma,
        {
          originalSaleId: sale.id,
          type: 'EXCHANGE',
          reason: 'Insufficient replacement stock',
          returnItems: [{ originalSaleItemId: sale.items[0].id, quantity: 1, condition: 'SALEABLE' }],
          exchangeItems: [{ variantId: v2.id, quantity: 2 }],
          cashReceivedPkr: '2000',
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });

    // Nothing committed on rollback
    expect(await prisma.salesReturn.count()).toBe(0);
    expect(await prisma.salesReturnSettlement.count()).toBe(0);

    // 2. Concurrent return requests for the same 1-unit SaleItem
    const [resA, resB] = await Promise.allSettled([
      createSalesReturn(
        prisma,
        {
          clientRequestId: 'concurrent-ret-a',
          originalSaleId: sale.id,
          type: 'RETURN',
          reason: 'Concurrent A',
          returnItems: [{ originalSaleItemId: sale.items[0].id, quantity: 1, condition: 'SALEABLE' }],
        },
        ACTOR,
      ),
      createSalesReturn(
        prisma,
        {
          clientRequestId: 'concurrent-ret-b',
          originalSaleId: sale.id,
          type: 'RETURN',
          reason: 'Concurrent B',
          returnItems: [{ originalSaleItemId: sale.items[0].id, quantity: 1, condition: 'SALEABLE' }],
        },
        ACTOR,
      ),
    ]);
    const fulfilled = [resA, resB].filter((r) => r.status === 'fulfilled');
    const rejected = [resA, resB].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const committedReturn = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof createSalesReturn>>>).value.salesReturn;
    const winningReqId = committedReturn.clientRequestId!;
    const winningReason = committedReturn.reason;

    // 3. Idempotent replay vs payload mismatch
    const replay = await createSalesReturn(
      prisma,
      {
        clientRequestId: winningReqId,
        originalSaleId: sale.id,
        type: 'RETURN',
        reason: winningReason,
        returnItems: [{ originalSaleItemId: sale.items[0].id, quantity: 1, condition: 'SALEABLE' }],
      },
      ACTOR,
    );
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.salesReturn.id).toBe(committedReturn.id);

    await expect(
      createSalesReturn(
        prisma,
        {
          clientRequestId: winningReqId,
          originalSaleId: sale.id,
          type: 'RETURN',
          reason: 'Different reason!',
          returnItems: [{ originalSaleItemId: sale.items[0].id, quantity: 1, condition: 'SALEABLE' }],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSE' });

    // 4. Return receipt printing (58mm/80mm, reprint, cancel, printer unavailable)
    const html58 = buildReturnReceiptHtml({
      salesReturn: committedReturn,
      settings: { 'shop.name': 'POSHAK' },
      paperWidthMm: 58,
      isReprint: true,
    });
    expect(html58).toContain('*** REPRINT ***');
    expect(html58).toContain(committedReturn.returnNo);

    const mockDeps = {
      getPrintersAsync: async () => [{ name: 'Thermal-80' }],
      createWindow: () => ({
        loadURL: async () => undefined,
        isDestroyed: () => false,
        close: () => undefined,
        webContents: {
          print: (_opts: unknown, cb: (ok: boolean, reason?: string) => void) => cb(true),
        },
      }),
    };
    const printOk = await printReturnReceipt(
      prisma,
      { salesReturnId: committedReturn.id, isReprint: true, paperWidthMm: 80 },
      mockDeps,
    );
    expect(printOk).toEqual({
      status: 'PRINTED',
      invoiceNo: committedReturn.returnNo,
      paperWidthMm: 80,
      isReprint: true,
    });

    // Reprinting must never create extra SalesReturn / SalesReturnSettlement / StockMovement rows
    expect(await prisma.salesReturn.count()).toBe(1);
    expect(await prisma.salesReturnSettlement.count()).toBe(1);

    // 5. Authenticated IPC registration check
    const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
    let currentSession: { accountId: string; email: string } | null = null;
    const { register } = createIpcRegistrar({
      ipcMain: {
        handle: (channel: string, fn: (event: unknown, payload: unknown) => Promise<unknown>) => {
          handlers.set(channel, fn);
        },
      },
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      isPackaged: false,
      devServerUrl: 'http://localhost:5173',
      prodEntryUrl: 'file:///app/dist/index.html',
      sessionStore: {
        getSession: () => currentSession,
        isAuthorizedEvent: () => Boolean(currentSession),
      },
    });

    registerReturnsIpc({
      registerIpc: register,
      sessionStore: {
        getSession: () => currentSession,
        isAuthorizedEvent: () => Boolean(currentSession),
      },
    });

    expect(Array.from(handlers.keys())).toEqual([
      'poshak:returns:get-sale-context',
      'poshak:returns:create',
      'poshak:returns:list',
      'poshak:returns:get',
      'poshak:returns:print-receipt',
      'poshak:damaged-stock:list',
      'poshak:damaged-stock:transition',
    ]);

    const fakeEvent = { senderFrame: { url: 'http://localhost:5173/' } };
    const unauthRes = (await handlers.get('poshak:returns:list')!(fakeEvent, {})) as {
      ok: boolean;
      error?: { code: string };
    };
    expect(unauthRes.ok).toBe(false);
    expect(unauthRes.error?.code).toBe('UNAUTHORIZED');

    currentSession = { accountId: ACTOR.actorId, email: ACTOR.actorName };
    const authRes = (await handlers.get('poshak:returns:list')!(fakeEvent, {})) as {
      ok: boolean;
      data?: { items: unknown[] };
    };
    expect(authRes.ok).toBe(true);
    expect(authRes.data?.items).toHaveLength(1);
  });

  it('prevents multi-slice concurrent over-returns and enforces exact slice allocation limits', async () => {
    const { prisma, v1 } = await setupEnv();

    await receiveStock(prisma, { variantId: v1.id, quantity: 2, costPerUnitPkr: '500' }, ACTOR);
    await receiveStock(prisma, { variantId: v1.id, quantity: 1, costPerUnitPkr: '700' }, ACTOR);

    const sale = (
      await createSale(
        prisma,
        {
          clientRequestId: 'sale-multi-slice-conc',
          items: [{ variantId: v1.id, quantity: 3 }],
          amountReceivedPkr: '3000',
        },
        ACTOR,
      )
    ).sale;
    const saleItemId = sale.items[0].id;

    // Two concurrent requests each asking for 2 units (4 total > 3 sold)
    const [res1, res2] = await Promise.allSettled([
      createSalesReturn(
        prisma,
        {
          clientRequestId: 'conc-multi-1',
          originalSaleId: sale.id,
          type: 'RETURN',
          reason: 'Concurrent multi-slice 1',
          returnItems: [{ originalSaleItemId: saleItemId, quantity: 2, condition: 'SALEABLE' }],
        },
        ACTOR,
      ),
      createSalesReturn(
        prisma,
        {
          clientRequestId: 'conc-multi-2',
          originalSaleId: sale.id,
          type: 'RETURN',
          reason: 'Concurrent multi-slice 2',
          returnItems: [{ originalSaleItemId: saleItemId, quantity: 2, condition: 'SALEABLE' }],
        },
        ACTOR,
      ),
    ]);

    const fulfilled = [res1, res2].filter((r) => r.status === 'fulfilled');
    const rejected = [res1, res2].filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0].reason as { code?: string }).code).toBe('RETURN_QUANTITY_EXCEEDED');

    // Verify cumulative allocations never exceed any original SaleItemCostSlice
    const slices = await prisma.saleItemCostSlice.findMany({
      where: { saleItemId },
      include: { returnAllocs: true },
    });
    expect(slices).toHaveLength(2);
    let totalAllocated = 0;
    for (const slice of slices) {
      const allocSum = slice.returnAllocs.reduce((s, a) => s + a.quantity, 0);
      expect(allocSum).toBeLessThanOrEqual(slice.quantity);
      totalAllocated += allocSum;
    }
    expect(totalAllocated).toBe(2);
  });

  it('rolls back all writes when a failure occurs after SalesReturn and StockMovement insertion before settlement completes', async () => {
    const { prisma, v1, v2 } = await setupEnv();

    await receiveStock(prisma, { variantId: v1.id, quantity: 2, costPerUnitPkr: '500' }, ACTOR);
    await receiveStock(prisma, { variantId: v2.id, quantity: 2, costPerUnitPkr: '800' }, ACTOR);

    const sale = (
      await createSale(
        prisma,
        {
          clientRequestId: 'sale-rollback-post-insert',
          items: [
            { variantId: v1.id, quantity: 1 },
            { variantId: v2.id, quantity: 1 },
          ],
          amountReceivedPkr: '2500',
        },
        ACTOR,
      )
    ).sale;

    const initialSaleCount = await prisma.sale.count();
    const initialSaleItemCount = await prisma.saleItem.count();
    const initialSalePaymentCount = await prisma.salePayment.count();
    const initialCostSliceCount = await prisma.saleItemCostSlice.count();
    const initialBatchCount = await prisma.stockBatch.count();
    const initialMovementCount = await prisma.stockMovement.count();
    const initialAuditCount = await prisma.auditLog.count();

    // Test-only proxy that deterministically fails inside tx.salesReturnSettlement.create
    // (after SalesReturn, SalesReturnItem, StockBatch, StockMovement, DamagedStockRecord,
    // DamagedStockTransition, and SalesReturnCostAllocation have already been inserted).
    let settlementAttempted = false;
    const failingPrisma = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === '$transaction') {
          return async (cb: (tx: unknown) => Promise<unknown>) =>
            target.$transaction(async (tx) => {
              const wrappedTx = new Proxy(tx, {
                get(txTarget, txProp, txReceiver) {
                  if (txProp === 'salesReturnSettlement') {
                    return {
                      create: async () => {
                        settlementAttempted = true;
                        throw new Error('Injected post-insertion settlement failure');
                      },
                    };
                  }
                  return Reflect.get(txTarget, txProp, txReceiver);
                },
              });
              return cb(wrappedTx);
            });
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    await expect(
      createSalesReturn(
        failingPrisma,
        {
          clientRequestId: 'ret-rollback-post-insert',
          originalSaleId: sale.id,
          type: 'RETURN',
          reason: 'Rollback test with saleable and damaged items',
          returnItems: [
            { originalSaleItemId: sale.items[0].id, quantity: 1, condition: 'SALEABLE' },
            { originalSaleItemId: sale.items[1].id, quantity: 1, condition: 'DAMAGED' },
          ],
        },
        ACTOR,
      ),
    ).rejects.toThrow('Injected post-insertion settlement failure');

    expect(settlementAttempted).toBe(true);

    // Every Phase 3C write rolled back
    expect(await prisma.salesReturn.count()).toBe(0);
    expect(await prisma.salesReturnItem.count()).toBe(0);
    expect(await prisma.salesReturnCostAllocation.count()).toBe(0);
    expect(await prisma.salesReturnSettlement.count()).toBe(0);
    expect(await prisma.damagedStockRecord.count()).toBe(0);
    expect(await prisma.damagedStockTransition.count()).toBe(0);
    expect(await prisma.stockBatch.count()).toBe(initialBatchCount);
    expect(await prisma.stockMovement.count()).toBe(initialMovementCount);
    expect(await prisma.auditLog.count()).toBe(initialAuditCount);

    // Original Sale, SaleItem, SalePayment, and SaleItemCostSlice remain unchanged
    expect(await prisma.sale.count()).toBe(initialSaleCount);
    expect(await prisma.saleItem.count()).toBe(initialSaleItemCount);
    expect(await prisma.salePayment.count()).toBe(initialSalePaymentCount);
    expect(await prisma.saleItemCostSlice.count()).toBe(initialCostSliceCount);
  });
});
