import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import ExcelJS from 'exceljs';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { initDatabase, closeDatabase } = require('../../electron/db/client.cjs');
const { seedDefaultSettings } = require('../../electron/db/seed.cjs');
const { createWorkspaceBackup, restoreWorkspaceBackup } = require('../../electron/db/backup.cjs');
const { updateSettings } = require('../../electron/services/settings.service.cjs');
const {
  listCategories,
  createSize,
  createColor,
} = require('../../electron/services/catalog.service.cjs');
const { createDesign } = require('../../electron/services/designs.service.cjs');
const { createVariant } = require('../../electron/services/variants.service.cjs');
const { generateInternalBarcode } = require('../../electron/services/barcodes.service.cjs');
const {
  receiveStock,
  adjustStock,
  consumeStockFifo,
  updateVariantThreshold,
  listInventory,
  listVariantBatches,
  listStockMovements,
  verifyStockIntegrity,
} = require('../../electron/services/inventory.service.cjs');
const {
  getOpeningStockStatus,
  previewOpeningStockImport,
  commitOpeningStockImport,
} = require('../../electron/services/opening-stock.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');
const ACTOR = { actorId: 'owner_acc_1', actorName: 'owner@poshak.pk' };

describe('electron/services/inventory & opening-stock (Phase 2D)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  async function setupInventoryEnv() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-p2d-'));
    tempDirs.push(root);
    const imagesDir = path.join(root, 'images');
    const backupsDir = path.join(root, 'backups');
    const dbFile = path.join(root, 'data', 'poshak.db');
    fs.mkdirSync(imagesDir, { recursive: true });
    fs.mkdirSync(backupsDir, { recursive: true });

    const conn = await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.2.3',
    });
    await seedDefaultSettings(conn.prisma);

    const cats = await listCategories(conn.prisma);
    const design = await createDesign(conn.prisma, imagesDir, {
      designCode: 'RS-201',
      name: 'Zari Embroidered Suit',
      categoryId: cats[0].id,
    });
    const sizeS = await createSize(conn.prisma, { name: 'Small', code: 'S', sortOrder: 1 });
    const sizeM = await createSize(conn.prisma, { name: 'Medium', code: 'M', sortOrder: 2 });
    const colorRed = await createColor(conn.prisma, { name: 'Crimson', code: 'CRM', hexCode: '#991b1b' });

    const v1 = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeS.id,
      colorId: colorRed.id,
      sellingPricePkr: '5500',
    });
    const v2 = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeM.id,
      colorId: colorRed.id,
      sellingPricePkr: '5800',
    });

    const b1 = await generateInternalBarcode(conn.prisma, { variantId: v1.id });
    const b2 = await generateInternalBarcode(conn.prisma, { variantId: v2.id });

    return { root, dbFile, imagesDir, backupsDir, ...conn, v1, v2, b1, b2 };
  }

  it('enforces authenticated actor, cross-variant batch FK, batch immutability, and movement ledger triggers', async () => {
    const { prisma, sqliteDb, v1, v2 } = await setupInventoryEnv();

    // Missing actor is rejected
    await expect(
      receiveStock(prisma, { variantId: v1.id, quantity: 5, costPerUnitPkr: '2500' }, null),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });

    const rec = await receiveStock(
      prisma,
      { variantId: v1.id, quantity: 5, costPerUnitPkr: '2500', sourceRef: 'Lot-A' },
      ACTOR,
    );
    expect(rec.movement.actorId).toBe(ACTOR.actorId);
    expect(rec.movement.actorName).toBe(ACTOR.actorName);

    // Cross-variant StockMovement (v2 referencing v1's batch) is blocked by SQLite composite FK
    expect(() =>
      sqliteDb
        .prepare(
          `INSERT INTO "StockMovement" ("id","variantId","batchId","movementType","quantityDelta","costStatus","unitCostPaisa","reason","actorId","actorName")
           VALUES ('bad_mv', ?, ?, 'STOCK_RECEIVED', 1, 'KNOWN', 250000, 'test', 'a', 'b')`,
        )
        .run(v2.id, rec.batch.id),
    ).toThrow(/FOREIGN KEY constraint failed/i);

    // StockBatch.variantId is immutable
    expect(() =>
      sqliteDb.prepare('UPDATE "StockBatch" SET "variantId" = ? WHERE "id" = ?').run(v2.id, rec.batch.id),
    ).toThrow(/immutable/i);

    // StockMovement ledger is append-only (UPDATE & DELETE blocked by triggers)
    expect(() =>
      sqliteDb.prepare('UPDATE "StockMovement" SET "quantityDelta" = 99 WHERE "id" = ?').run(rec.movement.id),
    ).toThrow(/immutable/i);
    expect(() =>
      sqliteDb.prepare('DELETE FROM "StockMovement" WHERE "id" = ?').run(rec.movement.id),
    ).toThrow(/immutable/i);
  });

  it('handles FIFO consumption across known, zero-cost, and unknown-cost batches and prevents negative stock', async () => {
    const { prisma, v1 } = await setupInventoryEnv();

    // Batch 1: 4 pcs @ PKR 2,800 (KNOWN)
    await receiveStock(prisma, { variantId: v1.id, quantity: 4, costPerUnitPkr: '2800' }, ACTOR);
    // Batch 2: 3 pcs @ Unknown cost
    await receiveStock(prisma, { variantId: v1.id, quantity: 3, costUnknown: true }, ACTOR);
    // Batch 3: 5 pcs @ PKR 3,000 (KNOWN)
    await receiveStock(prisma, { variantId: v1.id, quantity: 5, costPerUnitPkr: '3000' }, ACTOR);
    // Batch 4: 2 pcs @ genuine PKR 0 (KNOWN)
    await receiveStock(prisma, { variantId: v1.id, quantity: 2, costPerUnitPkr: '0' }, ACTOR);

    // Total = 14 pcs; known valuation = 4*2800 + 5*3000 + 2*0 = 26,200 PKR; unknown = 3 pcs
    const inv = await listInventory(prisma, { search: v1.sku });
    expect(inv.items[0].availableQty).toBe(14);
    expect(inv.items[0].knownCostValuePaisa).toBe('2620000');
    expect(inv.items[0].unknownCostUnits).toBe(3);

    // FIFO consume 8 pcs -> takes all 4 from Batch 1, all 3 from Batch 2 (unknown), and 1 from Batch 3
    const fifo = await prisma.$transaction((tx: unknown) =>
      consumeStockFifo(tx, {
        variantId: v1.id,
        quantity: 8,
        movementType: 'STOCK_OUT',
        reason: 'Simulated future sale FIFO test',
        actor: ACTOR,
      }),
    );

    expect(fifo.consumedSlices).toHaveLength(3);
    expect(fifo.consumedSlices[0].quantity).toBe(4);
    expect(fifo.consumedSlices[1].quantity).toBe(3);
    expect(fifo.consumedSlices[1].costStatus).toBe('UNKNOWN');
    expect(fifo.consumedSlices[1].unitCostPaisa).toBeNull();
    expect(fifo.consumedSlices[2].quantity).toBe(1);
    expect(fifo.knownCostTotalPaisa).toBe(4n * 280000n + 1n * 300000n);
    expect(fifo.unknownCostUnits).toBe(3);

    // Zero-remaining batches are preserved in history
    const batches = await listVariantBatches(prisma, { variantId: v1.id });
    expect(batches.batches).toHaveLength(4);
    expect(batches.batches[0].remainingQty).toBe(0);
    expect(batches.batches[1].remainingQty).toBe(0);
    expect(batches.batches[2].remainingQty).toBe(4);
    expect(batches.batches[3].remainingQty).toBe(2);

    // Negative stock prevention: remaining is 6; adjusting out 7 must fail
    await expect(
      adjustStock(
        prisma,
        { variantId: v1.id, direction: 'OUT', quantity: 7, reason: 'Over-deduct attempt' },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });

    const integrity = await verifyStockIntegrity(prisma, { variantId: v1.id });
    expect(integrity.ok).toBe(true);
    expect(integrity.globalBatchRemaining).toBe(6);
    expect(integrity.globalMovementNet).toBe(6);
  });

  it('validates opening stock Excel/CSV cost rules, prevents duplicate imports, and rolls back atomically', async () => {
    const { prisma, v1, v2, b1 } = await setupInventoryEnv();

    // 1. Invalid CSV: conflicting cost_unknown=true + numeric cost, and missing cost when cost_unknown=false
    const invalidCsv = [
      'barcode,sku,quantity,cost_per_unit_pkr,cost_unknown,notes',
      `${b1.code},,5,1500,true,Conflicting cost`,
      `,${v2.sku},3,,false,Missing cost`,
    ].join('\n');
    const badPreview = await previewOpeningStockImport(prisma, {
      fileName: 'bad.csv',
      fileBase64: Buffer.from(invalidCsv, 'utf8').toString('base64'),
    });
    expect(badPreview.errorRows).toHaveLength(2);
    expect(badPreview.errorRows[0].code).toBe('CONFLICTING_COST_FIELDS');
    expect(badPreview.errorRows[1].code).toBe('MISSING_PURCHASE_COST');

    await expect(
      commitOpeningStockImport(
        prisma,
        { fileName: 'bad.csv', fileBase64: Buffer.from(invalidCsv, 'utf8').toString('base64') },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'IMPORT_VALIDATION_FAILED' });

    // Confirm zero partial state left behind
    const statusBefore = await getOpeningStockStatus(prisma);
    expect(statusBefore.isInitialized).toBe(false);

    // 2. Valid .xlsx workbook using ExcelJS (one known cost, one blank+cost_unknown=true)
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Opening');
    ws.addRow(['barcode', 'sku', 'quantity', 'cost_per_unit_pkr', 'cost_unknown', 'notes']);
    ws.addRow([b1.code, '', 10, '2,800.50', false, 'Initial rack']);
    ws.addRow(['', v2.sku, 4, '', true, 'Old lot without receipt']);
    const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer());
    const xlsxB64 = xlsxBuf.toString('base64');

    const okPreview = await previewOpeningStockImport(prisma, {
      fileName: 'opening.xlsx',
      fileBase64: xlsxB64,
    });
    expect(okPreview.errorRows).toHaveLength(0);
    expect(okPreview.summary.totalUnits).toBe(14);
    expect(okPreview.summary.knownCostTotalPaisa).toBe('2800500');
    expect(okPreview.summary.unknownCostUnits).toBe(4);

    const committed = await commitOpeningStockImport(
      prisma,
      { fileName: 'opening.xlsx', fileBase64: xlsxB64 },
      ACTOR,
    );
    expect(committed.importKind).toBe('INITIAL');
    expect(committed.totalUnits).toBe(14);

    // 3. Re-importing exact same file is rejected (DUPLICATE_IMPORT_FILE)
    await expect(
      commitOpeningStockImport(
        prisma,
        { fileName: 'opening.xlsx', fileBase64: xlsxB64 },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'DUPLICATE_IMPORT_FILE' });

    // 4. Edited copy of opening file targeting same variant is blocked unless exceptional confirmations given
    const editedCsv = [
      'barcode,sku,quantity,cost_per_unit_pkr,cost_unknown',
      `${b1.code},,2,2900,false`,
    ].join('\n');
    const editedB64 = Buffer.from(editedCsv, 'utf8').toString('base64');

    await expect(
      commitOpeningStockImport(prisma, { fileName: 'edited.csv', fileBase64: editedB64 }, ACTOR),
    ).rejects.toMatchObject({ code: 'OPENING_STOCK_ALREADY_INITIALIZED' });

    await expect(
      commitOpeningStockImport(
        prisma,
        {
          fileName: 'edited.csv',
          fileBase64: editedB64,
          confirmExceptionalSecondImport: true,
          reason: 'Missed loft cartons',
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'DUPLICATE_OPENING_VARIANT_CONFIRMATION_REQUIRED' });

    // Duplicate variant rows within one file rejected
    const dupRowCsv = [
      'barcode,sku,quantity,cost_per_unit_pkr',
      `${b1.code},,2,2500`,
      `,${v1.sku},3,2500`,
    ].join('\n');
    const dupPreview = await previewOpeningStockImport(prisma, {
      fileName: 'dup.csv',
      fileBase64: Buffer.from(dupRowCsv, 'utf8').toString('base64'),
    });
    expect(dupPreview.errorRows).toHaveLength(1);
    expect(dupPreview.errorRows[0].code).toBe('DUPLICATE_IMPORT_ROW');
  });

  it('enforces low-stock threshold precedence, rollback/integrity diagnostics, concurrency, and backup/restore preservation', async () => {
    const { root, dbFile, imagesDir, backupsDir, prisma, sqliteDb, v1, v2 } = await setupInventoryEnv();

    await receiveStock(prisma, { variantId: v1.id, quantity: 4, costPerUnitPkr: '2500' }, ACTOR);
    await receiveStock(prisma, { variantId: v2.id, quantity: 4, costPerUnitPkr: '2500' }, ACTOR);

    // Global default is 2 -> neither is low stock
    let inv = await listInventory(prisma);
    expect(inv.items.every((i: { isLowStock: boolean }) => !i.isLowStock)).toBe(true);

    // Set custom threshold 10 on v1; update global threshold to 5 -> v2 inherits 5, v1 stays 10
    await updateVariantThreshold(prisma, { variantId: v1.id, lowStockThreshold: 10 }, ACTOR);
    await updateSettings(prisma, [{ key: 'inventory.defaultLowStockThreshold', value: '5' }]);

    inv = await listInventory(prisma);
    const itemV1 = inv.items.find((i: { id: string }) => i.id === v1.id);
    const itemV2 = inv.items.find((i: { id: string }) => i.id === v2.id);
    expect(itemV1.effectiveThreshold).toBe(10);
    expect(itemV1.isLowStock).toBe(true);
    expect(itemV2.effectiveThreshold).toBe(5);
    expect(itemV2.isLowStock).toBe(true);

    // Clear v1 custom threshold -> reverts to global 5
    await updateVariantThreshold(prisma, { variantId: v1.id, lowStockThreshold: null }, ACTOR);
    const batchesV1 = await listVariantBatches(prisma, { variantId: v1.id });
    expect(batchesV1.effectiveThreshold).toBe(5);

    // Concurrent receipts & adjustments preserve invariant
    await Promise.all([
      receiveStock(prisma, { variantId: v1.id, quantity: 3, costPerUnitPkr: '2600' }, ACTOR),
      receiveStock(prisma, { variantId: v1.id, quantity: 2, costPerUnitPkr: '2700' }, ACTOR),
      adjustStock(prisma, { variantId: v1.id, direction: 'OUT', quantity: 1, reason: 'Concurrent out' }, ACTOR),
    ]);

    // Simulated failed transaction rolls back cleanly without violating invariant
    await expect(
      prisma.$transaction(async (tx: unknown) => {
        await consumeStockFifo(tx, {
          variantId: v1.id,
          quantity: 2,
          movementType: 'STOCK_ADJUSTMENT_OUT',
          reason: 'Should roll back',
          actor: ACTOR,
        });
        throw new Error('Simulated crash mid-tx');
      }),
    ).rejects.toThrow(/Simulated crash/);

    const cleanIntegrity = await verifyStockIntegrity(prisma);
    expect(cleanIntegrity.ok).toBe(true);
    expect(cleanIntegrity.globalBatchRemaining).toBe(12); // v1: 4+3+2-1 = 8, v2: 4 -> 12

    // Workspace backup & restore preserves inventory batches & movements
    const bundleDir = path.join(root, 'test-bundle');
    await createWorkspaceBackup({
      sqliteDb,
      imagesDir,
      destBundleDir: bundleDir,
      appVersion: '0.2.3',
    });

    await receiveStock(prisma, { variantId: v2.id, quantity: 9, costPerUnitPkr: '2500' }, ACTOR);
    expect((await verifyStockIntegrity(prisma)).globalBatchRemaining).toBe(21);

    await restoreWorkspaceBackup({
      bundleDir,
      dataDir: path.dirname(dbFile),
      dbFile,
      imagesDir,
      backupsDir,
      closeConnections: () => closeDatabase(),
      reopenConnections: () =>
        initDatabase({
          dbFile,
          migrationsDir: PROJECT_MIGRATIONS_DIR,
          backupsDir,
          appVersion: '0.2.3',
        }),
    });

    const reopened = await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.2.3',
    });
    const restoredIntegrity = await verifyStockIntegrity(reopened.prisma);
    expect(restoredIntegrity.ok).toBe(true);
    expect(restoredIntegrity.globalBatchRemaining).toBe(12);

    // Keyset cursor pagination on movements
    const page1 = await listStockMovements(reopened.prisma, { limit: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await listStockMovements(reopened.prisma, { limit: 2, cursor: page1.nextCursor });
    expect(page2.items.length).toBeGreaterThan(0);
    expect(page2.items[0].id).not.toBe(page1.items[1].id);
  });

  it('detects out-of-band stock integrity discrepancies via verifyStockIntegrity', async () => {
    const { prisma, sqliteDb, v1 } = await setupInventoryEnv();
    const rec = await receiveStock(prisma, { variantId: v1.id, quantity: 5, costPerUnitPkr: '2000' }, ACTOR);

    // Simulate direct out-of-band batch tampering (bypassing service)
    sqliteDb.prepare('UPDATE "StockBatch" SET "remainingQty" = 2 WHERE "id" = ?').run(rec.batch.id);

    const report = await verifyStockIntegrity(prisma);
    expect(report.ok).toBe(false);
    expect(report.discrepancies).toHaveLength(1);
    expect(report.discrepancies[0]).toMatchObject({
      variantId: v1.id,
      sku: v1.sku,
      batchRemaining: 2,
      movementNet: 5,
      delta: -3,
    });
  });
});
