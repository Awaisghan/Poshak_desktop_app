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
const { createSale } = require('../../electron/services/sales.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');

describe('Phase 3C Stage 1 — Sales Returns & Exchanges schema, migration, backup, constraints & triggers', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('creates pre-migration backup, applies migration cleanly, preserves FK integrity, and enforces CHECK/trigger rules', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-3c-stage1-'));
    tempDirs.push(root);
    const dbFile = path.join(root, 'data', 'poshak.db');
    const backupsDir = path.join(root, 'backups');
    const imagesDir = path.join(root, 'images');
    fs.mkdirSync(imagesDir, { recursive: true });
    fs.mkdirSync(backupsDir, { recursive: true });

    // 1. Initialize database through all migrations including Phase 3C
    const conn = await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.4.0-3c-stage1',
    });
    await seedDefaultSettings(conn.prisma);

    // Verify pre-migration / verified backup capability
    const backupPath = path.join(backupsDir, 'stage1-returns-verified.db');
    await createVerifiedBackup(conn.sqliteDb, backupPath);
    expect(verifyDatabaseFile(backupPath)).toBe(true);

    // 2. Verify DocumentSequence seeded idempotently with SALES_RETURN
    const seqs = await conn.prisma.documentSequence.findMany({ orderBy: { name: 'asc' } });
    expect(seqs).toEqual(
      expect.arrayContaining([
        { name: 'PURCHASE_INVOICE', nextValue: 0 },
        { name: 'SALES_RETURN', nextValue: 0 },
        { name: 'SALE_INVOICE', nextValue: 0 },
      ]),
    );

    // 3. Verify PRAGMA foreign_key_check is clean
    expect(conn.sqliteDb.pragma('foreign_key_check')).toEqual([]);

    // 4. Seed catalog, two variants, stock, and a confirmed Sale
    const cats = await listCategories(conn.prisma);
    const design = await createDesign(conn.prisma, imagesDir, {
      designCode: 'RET-01',
      name: 'Return Test Suit',
      categoryId: cats[0].id,
    });
    const sizeM = await createSize(conn.prisma, { name: 'Medium', code: 'M', sortOrder: 1 });
    const sizeL = await createSize(conn.prisma, { name: 'Large', code: 'L', sortOrder: 2 });
    const color = await createColor(conn.prisma, { name: 'Ivory', code: 'IVR' });

    const variantA = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeM.id,
      colorId: color.id,
      sellingPricePkr: '5000',
    });
    const variantB = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeL.id,
      colorId: color.id,
      sellingPricePkr: '6000',
    });

    await receiveStock(
      conn.prisma,
      { variantId: variantA.id, quantity: 5, costPerUnitPkr: '3000' },
      { actorId: 'owner_1', actorName: 'owner@poshak.pk' },
    );
    const repStock = await receiveStock(
      conn.prisma,
      { variantId: variantB.id, quantity: 3, costPerUnitPkr: '3600' },
      { actorId: 'owner_1', actorName: 'owner@poshak.pk' },
    );

    const saleResult = await createSale(
      conn.prisma,
      {
        clientRequestId: 'sale-req-1',
        items: [{ variantId: variantA.id, quantity: 2 }],
        amountReceivedPkr: '10000',
      },
      { actorId: 'owner_1', actorName: 'owner@poshak.pk' },
    );
    const saleId = saleResult.sale?.id ?? saleResult.id;
    const sale = await conn.prisma.sale.findUniqueOrThrow({ where: { id: saleId } });
    const saleItem = await conn.prisma.saleItem.findFirstOrThrow({
      where: { saleId: sale.id },
      include: { costSlices: true },
    });
    const saleCostSlice = saleItem.costSlices[0];

    // 5. Verify SalesReturn CHECK constraints:
    // 5a. Empty reason rejected
    await expect(
      conn.prisma.salesReturn.create({
        data: {
          returnNo: 'RET-000001',
          originalSaleId: sale.id,
          type: 'RETURN',
          status: 'COMPLETED',
          totalReturnValuePaisa: 500000n,
          totalReplacementValuePaisa: 0n,
          netDifferencePaisa: -500000n,
          settlementType: 'CASH_REFUND',
          cashRefundPaisa: 500000n,
          reason: '   ',
          actorId: 'owner_1',
          actorName: 'owner@poshak.pk',
        },
      }),
    ).rejects.toThrow(/CHECK constraint failed/i);

    // 5b. Pure RETURN with 0 netDifference cannot use EVEN_EXCHANGE (must be NO_CASH_MOVEMENT)
    await expect(
      conn.prisma.salesReturn.create({
        data: {
          returnNo: 'RET-000001',
          originalSaleId: sale.id,
          type: 'RETURN',
          status: 'COMPLETED',
          totalReturnValuePaisa: 0n,
          totalReplacementValuePaisa: 0n,
          netDifferencePaisa: 0n,
          settlementType: 'EVEN_EXCHANGE',
          reason: 'Zero value return test',
          actorId: 'owner_1',
          actorName: 'owner@poshak.pk',
        },
      }),
    ).rejects.toThrow(/CHECK constraint failed/i);

    // 5c. Valid NO_CASH_MOVEMENT pure return succeeds and reconciles with SalesReturnSettlement
    const zeroReturn = await conn.prisma.salesReturn.create({
      data: {
        returnNo: 'RET-000001',
        originalSaleId: sale.id,
        type: 'RETURN',
        status: 'COMPLETED',
        totalReturnValuePaisa: 0n,
        totalReplacementValuePaisa: 0n,
        netDifferencePaisa: 0n,
        settlementType: 'NO_CASH_MOVEMENT',
        reason: 'Free promotional item return',
        actorId: 'owner_1',
        actorName: 'owner@poshak.pk',
      },
    });

    // Mismatched settlement amount rejected by SalesReturnSettlement_reconcile_header trigger
    expect(() =>
      conn.sqliteDb
        .prepare(
          `INSERT INTO "SalesReturnSettlement" ("id", "salesReturnId", "direction", "method", "settlementAmountPaisa", "cashTenderedPaisa", "changeReturnedPaisa", "actorId", "actorName")
           VALUES ('set_bad', ?, 'OUTBOUND_REFUND', 'CASH', 100, 0, 0, 'owner_1', 'owner@poshak.pk')`,
        )
        .run(zeroReturn.id),
    ).toThrow(/does not reconcile with SalesReturn header/i);

    await conn.prisma.salesReturnSettlement.create({
      data: {
        salesReturnId: zeroReturn.id,
        direction: 'NONE',
        method: 'NONE',
        settlementAmountPaisa: 0n,
        actorId: 'owner_1',
        actorName: 'owner@poshak.pk',
      },
    });

    // 6. Verify Exchange + Saleable Restock + Damaged Quarantine + Composite FKs + Immutability Triggers
    const exchangeReturn = await conn.prisma.salesReturn.create({
      data: {
        returnNo: 'RET-000002',
        clientRequestId: 'ret-req-2',
        requestHash: 'hash_ret_2',
        originalSaleId: sale.id,
        type: 'EXCHANGE',
        status: 'COMPLETED',
        totalReturnValuePaisa: 500000n,
        totalReplacementValuePaisa: 550000n,
        netDifferencePaisa: 50000n,
        settlementType: 'CASH_ADDITIONAL_PAYMENT',
        cashReceivedPaisa: 100000n,
        changeReturnedPaisa: 50000n,
        knownReturnedCogsPaisa: 300000n,
        knownReplacementCogsPaisa: 360000n,
        reason: 'Customer exchanged M for L',
        actorId: 'owner_1',
        actorName: 'owner@poshak.pk',
      },
    });

    await conn.prisma.salesReturnSettlement.create({
      data: {
        salesReturnId: exchangeReturn.id,
        direction: 'INBOUND_PAYMENT',
        method: 'CASH',
        settlementAmountPaisa: 50000n,
        cashTenderedPaisa: 100000n,
        changeReturnedPaisa: 50000n,
        actorId: 'owner_1',
        actorName: 'owner@poshak.pk',
      },
    });

    const returnItem = await conn.prisma.salesReturnItem.create({
      data: {
        salesReturnId: exchangeReturn.id,
        originalSaleItemId: saleItem.id,
        variantId: variantA.id,
        quantity: 1,
        condition: 'SALEABLE',
        refundAmountPaisa: 500000n,
        knownCostRestoredPaisa: 300000n,
      },
    });

    const restockBatch = await conn.prisma.stockBatch.create({
      data: {
        variantId: variantA.id,
        sourceType: 'RETURN_RESTOCK',
        costStatus: 'KNOWN',
        costPerUnitPaisa: 300000n,
        receivedQty: 1,
        remainingQty: 1,
      },
    });

    const restockMovement = await conn.prisma.stockMovement.create({
      data: {
        variantId: variantA.id,
        batchId: restockBatch.id,
        movementType: 'STOCK_ADJUSTMENT_IN',
        quantityDelta: 1,
        costStatus: 'KNOWN',
        unitCostPaisa: 300000n,
        reason: 'Sales return saleable restock',
        referenceType: 'SALES_RETURN',
        referenceId: exchangeReturn.id,
        actorId: 'owner_1',
        actorName: 'owner@poshak.pk',
      },
    });

    // Composite FK rejects mismatched variantId in SalesReturnCostAllocation
    await expect(
      conn.prisma.salesReturnCostAllocation.create({
        data: {
          salesReturnItemId: returnItem.id,
          originalCostSliceId: saleCostSlice.id,
          variantId: variantB.id, // mismatched!
          originalBatchId: saleCostSlice.batchId,
          originalMovementId: saleCostSlice.movementId,
          quantity: 1,
          costStatus: 'KNOWN',
          unitCostPaisa: 300000n,
          restockBatchId: restockBatch.id,
          restockMovementId: restockMovement.id,
        },
      }),
    ).rejects.toThrow(/FOREIGN KEY constraint/i);

    const costAlloc = await conn.prisma.salesReturnCostAllocation.create({
      data: {
        salesReturnItemId: returnItem.id,
        originalCostSliceId: saleCostSlice.id,
        variantId: variantA.id,
        originalBatchId: saleCostSlice.batchId,
        originalMovementId: saleCostSlice.movementId,
        quantity: 1,
        costStatus: 'KNOWN',
        unitCostPaisa: 300000n,
        restockBatchId: restockBatch.id,
        restockMovementId: restockMovement.id,
      },
    });

    // Exchange item with discount + cost slice
    const exchangeItem = await conn.prisma.salesExchangeItem.create({
      data: {
        salesReturnId: exchangeReturn.id,
        variantId: variantB.id,
        sortOrder: 0,
        skuSnapshot: variantB.sku,
        productNameSnapshot: design.name,
        sizeSnapshot: 'L',
        colorSnapshot: 'Ivory',
        quantity: 1,
        unitPricePaisa: 600000n,
        discountPaisa: 50000n,
        lineTotalPaisa: 550000n,
        knownCogsPaisa: 360000n,
      },
    });

    const exMovement = await conn.prisma.stockMovement.create({
      data: {
        variantId: variantB.id,
        batchId: repStock.batch.id,
        movementType: 'STOCK_OUT',
        quantityDelta: -1,
        costStatus: 'KNOWN',
        unitCostPaisa: 360000n,
        reason: 'Sales exchange replacement issue',
        referenceType: 'SALES_EXCHANGE',
        referenceId: exchangeReturn.id,
        actorId: 'owner_1',
        actorName: 'owner@poshak.pk',
      },
    });

    await conn.prisma.salesExchangeItemCostSlice.create({
      data: {
        exchangeItemId: exchangeItem.id,
        variantId: variantB.id,
        batchId: repStock.batch.id,
        movementId: exMovement.id,
        quantity: 1,
        costStatus: 'KNOWN',
        unitCostPaisa: 360000n,
      },
    });

    // 7. Immutability triggers block updates & deletes
    expect(() =>
      conn.sqliteDb
        .prepare('UPDATE "SalesReturn" SET "reason" = ? WHERE "id" = ?')
        .run('tampered', exchangeReturn.id),
    ).toThrow(/SalesReturn records are immutable/i);

    expect(() =>
      conn.sqliteDb.prepare('DELETE FROM "SalesReturn" WHERE "id" = ?').run(exchangeReturn.id),
    ).toThrow(/SalesReturn records cannot be deleted/i);

    expect(() =>
      conn.sqliteDb
        .prepare('UPDATE "SalesReturnCostAllocation" SET "quantity" = 2 WHERE "id" = ?')
        .run(costAlloc.id),
    ).toThrow(/SalesReturnCostAllocation records are immutable/i);

    // 8. DamagedStockRecord lifecycle: QUARANTINED -> WRITTEN_OFF allowed; WRITTEN_OFF -> QUARANTINED blocked
    const damagedReturnItem = await conn.prisma.salesReturnItem.create({
      data: {
        salesReturnId: zeroReturn.id,
        originalSaleItemId: saleItem.id,
        variantId: variantA.id,
        quantity: 1,
        condition: 'DAMAGED',
        refundAmountPaisa: 0n,
        knownCostRestoredPaisa: 300000n,
      },
    });

    const damaged = await conn.prisma.damagedStockRecord.create({
      data: {
        salesReturnItemId: damagedReturnItem.id,
        variantId: variantA.id,
        condition: 'DAMAGED',
        quantity: 1,
        knownCostPaisa: 300000n,
        status: 'QUARANTINED',
        actorId: 'owner_1',
        actorName: 'owner@poshak.pk',
      },
    });

    // Allowed transition: QUARANTINED -> WRITTEN_OFF
    const writtenOff = await conn.prisma.damagedStockRecord.update({
      where: { id: damaged.id },
      data: { status: 'WRITTEN_OFF' },
    });
    expect(writtenOff.status).toBe('WRITTEN_OFF');

    // Disallowed transition: WRITTEN_OFF -> QUARANTINED
    expect(() =>
      conn.sqliteDb
        .prepare('UPDATE "DamagedStockRecord" SET "status" = ? WHERE "id" = ?')
        .run('QUARANTINED', damaged.id),
    ).toThrow(/can only transition from QUARANTINED/i);

    // Final FK check
    expect(conn.sqliteDb.pragma('foreign_key_check')).toEqual([]);
  });
});
