import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { StockReportsView } from '../../src/features/reports/StockReportsView';

const require = createRequire(import.meta.url);
const { initDatabase, closeDatabase } = require('../../electron/db/client.cjs');
const { seedDefaultSettings } = require('../../electron/db/seed.cjs');
const { createLogger } = require('../../electron/utils/logger.cjs');
const { createSessionStore } = require('../../electron/services/session.service.cjs');
const { registerAllIpc } = require('../../electron/ipc/index.cjs');
const {
  listCategories,
  createSize,
  createColor,
} = require('../../electron/services/catalog.service.cjs');
const { createDesign } = require('../../electron/services/designs.service.cjs');
const { createVariant } = require('../../electron/services/variants.service.cjs');
const { receiveStock } = require('../../electron/services/inventory.service.cjs');
const { createSale } = require('../../electron/services/sales.service.cjs');
const { getStockReport } = require('../../electron/services/stock-reports.service.cjs');
const { buildStockReportHtml } = require('../../electron/services/receipt.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');
const DEV_URL = 'http://127.0.0.1:5173';
const ACTOR = { actorId: 'owner_1', actorName: 'owner@poshak.pk' };

describe('Phase 5D — Stock & FIFO Valuation Reports (Valuation, Unknown-Cost, Low/Out-of-Stock, Dead Stock, Print HTML, IPC & UI)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('computes exact multi-batch FIFO valuation, unknown-cost batches, low/out-of-stock alerts, dead stock, and A4 print HTML', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-5d-stock-'));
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
      appVersion: '0.9.5-5d',
    });
    await seedDefaultSettings(conn.prisma);

    const cats = await listCategories(conn.prisma);
    const design = await createDesign(conn.prisma, imagesDir, {
      designCode: 'STK-01',
      name: 'Chiffon Formal',
      categoryId: cats[0].id,
    });
    const sizeS = await createSize(conn.prisma, { name: 'Small', code: 'S', sortOrder: 1 });
    const sizeM = await createSize(conn.prisma, { name: 'Medium', code: 'M', sortOrder: 2 });
    const sizeL = await createSize(conn.prisma, { name: 'Large', code: 'L', sortOrder: 3 });
    const sizeXL = await createSize(conn.prisma, { name: 'XL', code: 'XL', sortOrder: 4 });
    const color = await createColor(conn.prisma, { name: 'Emerald', code: 'EMR' });

    // Variant 1: Healthy multi-batch FIFO (5 @ 2,000 + 3 @ 2,500 = 17,500 PKR cost; 8 @ 4,000 = 32,000 PKR retail)
    // Received 90 days ago, but sold 1 unit 5 days ago -> NOT dead stock!
    const vHealthy = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeS.id,
      colorId: color.id,
      sellingPricePkr: '4000',
    });
    const b1 = await receiveStock(conn.prisma, { variantId: vHealthy.id, quantity: 6, costPerUnitPkr: '2000' }, ACTOR);
    const b2 = await receiveStock(conn.prisma, { variantId: vHealthy.id, quantity: 3, costPerUnitPkr: '2500' }, ACTOR);
    await createSale(
      conn.prisma,
      { items: [{ variantId: vHealthy.id, quantity: 1 }], amountReceivedPkr: '4000' },
      ACTOR,
    );

    // Variant 2: Dead stock (4 @ 3,000 = 12,000 PKR cost, received 100 days ago, never sold!)
    const vDead = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeM.id,
      colorId: color.id,
      sellingPricePkr: '5000',
    });
    const bDead = await receiveStock(conn.prisma, { variantId: vDead.id, quantity: 4, costPerUnitPkr: '3000' }, ACTOR);

    // Variant 3: Low stock + Unknown cost (2 units, costUnknown = true, threshold = 2 -> LOW_STOCK)
    const vUnknownLow = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeL.id,
      colorId: color.id,
      sellingPricePkr: '4500',
    });
    await receiveStock(conn.prisma, { variantId: vUnknownLow.id, quantity: 2, costUnknown: true }, ACTOR);

    // Variant 4: Out of stock (0 units -> OUT_OF_STOCK)
    await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeXL.id,
      colorId: color.id,
      sellingPricePkr: '4500',
    });

    // Backdate b1, b2, and bDead receivedAt to 100 days ago
    const now = new Date('2026-12-10T10:00:00.000Z');
    const oldIso = new Date(now.getTime() - 100 * 24 * 60 * 60 * 1000).toISOString();
    conn.sqliteDb.prepare('UPDATE "StockBatch" SET "receivedAt" = ? WHERE "id" IN (?, ?, ?)').run(
      oldIso,
      b1.batch.id,
      b2.batch.id,
      bDead.batch.id,
    );

    const report = await getStockReport(conn.prisma, { deadStockDays: 60 }, { now });

    // Totals:
    // vHealthy: 5 * 2,000 + 3 * 2,500 = 17,500 PKR (8 pcs, retail 32,000)
    // vDead: 4 * 3,000 = 12,000 PKR (4 pcs, retail 20,000)
    // vUnknownLow: 0 known cost, 2 unknown units (2 pcs, retail 9,000)
    // vOutOfStock: 0 pcs
    // Total units = 14; Known cost units = 12; Unknown cost units = 2
    // Total FIFO Valuation = 29,500 PKR (2,950,000 paisa); Total Retail = 61,000 PKR (6,100,000 paisa)
    expect(report.summary.activeVariantCount).toBe(4);
    expect(report.summary.totalStockUnits).toBe(14);
    expect(report.summary.totalKnownCostUnits).toBe(12);
    expect(report.summary.totalUnknownCostUnits).toBe(2);
    expect(report.summary.fifoCostValuationPaisa).toBe('2950000');
    expect(report.summary.retailValuationPaisa).toBe('6100000');

    // Low & Out-of-stock: vOutOfStock (0) + vUnknownLow (2 <= 2)
    expect(report.summary.lowStockCount).toBe(2);
    expect(report.summary.outOfStockCount).toBe(1);
    expect(report.lowStockItems[0].severity).toBe('OUT_OF_STOCK');
    expect(report.lowStockItems[1].severity).toBe('LOW_STOCK');

    // Unknown-cost batches
    expect(report.unknownCostBatches).toHaveLength(1);
    expect(report.unknownCostBatches[0].remainingQty).toBe(2);

    // Dead stock: ONLY vDead (vHealthy had a recent sale today!)
    expect(report.summary.deadStockVariantCount).toBe(1);
    expect(report.summary.deadStockUnits).toBe(4);
    expect(report.summary.deadStockFifoValuePaisa).toBe('1200000');
    expect(report.deadStockItems[0].variantId).toBe(vDead.id);
    expect(report.deadStockItems[0].daysIdle).toBeGreaterThanOrEqual(100);

    // Design rollup & designId filtering
    expect(report.availableDesigns).toHaveLength(1);
    expect(report.byDesign).toHaveLength(1);
    expect(report.byDesign[0].designId).toBe(design.id);
    expect(report.byDesign[0].fifoCostValuationPaisa).toBe('2950000');

    const filteredByDesign = await getStockReport(conn.prisma, { designId: design.id, deadStockDays: 60 }, { now });
    expect(filteredByDesign.valuationRows).toHaveLength(4);

    // Printable A4 HTML check
    const html = buildStockReportHtml({ report, settings: { 'shop.name': 'POSHAK' } });
    expect(html).toContain('Stock &amp; FIFO Valuation Report');
    expect(html).toContain('Valuation by Design');
    expect(html).toContain('29,500.00');
    expect(html).toContain('Unknown-Cost Disclosure');
    expect(html).toContain('Dead Stock');
  });

  it('exposes narrow stock report preload APIs, enforces IPC auth/Zod/session invalidation, and renders StockReportsView cleanly', async () => {
    const preloadSource = fs.readFileSync(path.resolve('electron/preload.cjs'), 'utf8');
    expect(preloadSource).toContain('poshak:reports:stock');
    expect(preloadSource).toContain('poshak:reports:print-stock');

    const html = renderToStaticMarkup(React.createElement(StockReportsView));
    expect(html).toContain('Stock &amp; FIFO Valuation Reports');
    expect(html).toContain('Print Stock Report (A4)');

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-5d-ipc-'));
    tempDirs.push(root);
    const dbFile = path.join(root, 'data', 'poshak.db');
    const backupsDir = path.join(root, 'backups');
    fs.mkdirSync(backupsDir, { recursive: true });
    await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.9.5',
    });

    const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
    const sessionStore = createSessionStore();
    registerAllIpc({
      ipcMain: {
        handle: (channel: string, fn: (event: unknown, payload: unknown) => Promise<unknown>) => {
          handlers.set(channel, fn);
        },
      },
      app: { getVersion: () => '0.9.5', isPackaged: false },
      appPaths: {
        dataDir: path.join(root, 'data'),
        dbFile,
        imagesDir: path.join(root, 'images'),
        backupsDir,
        logsDir: path.join(root, 'logs'),
      },
      logger: createLogger(path.join(root, 'logs')),
      sessionStore,
      devServerUrl: DEV_URL,
      prodEntryUrl: 'file:///index.html',
    });

    const trustedEvent = {
      sender: { id: 1 },
      senderFrame: { url: DEV_URL, routingId: 10, parent: null },
    };

    const unauth = (await handlers.get('poshak:reports:stock')!(trustedEvent, undefined)) as {
      ok: boolean;
      error?: { code: string };
    };
    expect(unauth.ok).toBe(false);
    expect(unauth.error?.code).toBe('UNAUTHORIZED');

    sessionStore.startSession({
      accountId: ACTOR.actorId,
      email: ACTOR.actorName,
      event: trustedEvent,
    });

    const okRes = (await handlers.get('poshak:reports:stock')!(trustedEvent, { deadStockDays: 90 })) as {
      ok: boolean;
      data?: { deadStockDays: number };
    };
    expect(okRes.ok).toBe(true);
    expect(okRes.data?.deadStockDays).toBe(90);

    const badPayload = (await handlers.get('poshak:reports:stock')!(trustedEvent, {
      deadStockDays: 60,
      extra: 'nope',
    })) as { ok: boolean; error?: { code: string } };
    expect(badPayload.ok).toBe(false);
    expect(badPayload.error?.code).toBe('VALIDATION_ERROR');

    sessionStore.invalidateSession();
    const afterLogout = (await handlers.get('poshak:reports:stock')!(trustedEvent, undefined)) as {
      ok: boolean;
      error?: { code: string };
    };
    expect(afterLogout.ok).toBe(false);
    expect(afterLogout.error?.code).toBe('UNAUTHORIZED');
  });
});
