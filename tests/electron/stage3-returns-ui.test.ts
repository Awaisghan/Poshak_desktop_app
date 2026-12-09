import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { ReturnsWorkspace } from '../../src/features/returns/ReturnsWorkspace';
import { ReturnHistoryTab } from '../../src/features/returns/ReturnHistoryTab';
import { DamagedStockTab } from '../../src/features/returns/DamagedStockTab';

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

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');
const DEV_URL = 'http://127.0.0.1:5173';

describe('Phase 3C Stage 3 — Returns, Exchanges & Damaged Stock UI + Preload IPC Integration', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  function setupIpcHarness() {
    const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
    const sessionStore = createSessionStore();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-3c-stage3-'));
    tempDirs.push(root);
    const logger = createLogger(path.join(root, 'logs'));

    registerAllIpc({
      ipcMain: {
        handle: (channel: string, fn: (event: unknown, payload: unknown) => Promise<unknown>) => {
          handlers.set(channel, fn);
        },
      },
      app: { getVersion: () => '0.4.0', isPackaged: false },
      appPaths: {
        dataDir: path.join(root, 'data'),
        dbFile: path.join(root, 'data', 'poshak.db'),
        imagesDir: path.join(root, 'images'),
        backupsDir: path.join(root, 'backups'),
        logsDir: path.join(root, 'logs'),
      },
      logger,
      sessionStore,
      devServerUrl: DEV_URL,
      prodEntryUrl: 'file:///index.html',
    });

    const trustedEvent = {
      sender: { id: 1 },
      senderFrame: { url: DEV_URL, routingId: 10, parent: null },
    };
    const untrustedEvent = {
      sender: { id: 1 },
      senderFrame: { url: 'https://evil.example', routingId: 10, parent: null },
    };

    return { root, handlers, sessionStore, trustedEvent, untrustedEvent };
  }

  it('exposes Phase 3C preload methods without raw IPC/Node APIs and renders all Returns UI tabs', () => {
    const preloadSource = fs.readFileSync(path.resolve('electron/preload.cjs'), 'utf8');
    expect(preloadSource).toContain('poshak:returns:get-sale-context');
    expect(preloadSource).toContain('poshak:returns:create');
    expect(preloadSource).toContain('poshak:returns:list');
    expect(preloadSource).toContain('poshak:returns:get');
    expect(preloadSource).toContain('poshak:returns:print-receipt');
    expect(preloadSource).toContain('poshak:damaged-stock:list');
    expect(preloadSource).toContain('poshak:damaged-stock:transition');
    expect(preloadSource).not.toContain('ipcRenderer.on');
    expect(preloadSource).not.toContain('require(' + "'fs'");

    const workspaceHtml = renderToStaticMarkup(React.createElement(ReturnsWorkspace));
    expect(workspaceHtml).toContain('New Return / Exchange');
    expect(workspaceHtml).toContain('Return History &amp; Receipts');
    expect(workspaceHtml).toContain('Damaged Stock Quarantine');

    const historyHtml = renderToStaticMarkup(React.createElement(ReturnHistoryTab));
    expect(historyHtml).toContain('Return &amp; Exchange History');

    const damagedHtml = renderToStaticMarkup(React.createElement(DamagedStockTab));
    expect(damagedHtml).toContain('Damaged &amp; Defective Stock Quarantine');
  });

  it('executes full return, exchange, damaged-stock transition, validation, and relogin IPC workflows', async () => {
    const { root, handlers, sessionStore, trustedEvent, untrustedEvent } = setupIpcHarness();
    const dbFile = path.join(root, 'data', 'poshak.db');
    const backupsDir = path.join(root, 'backups');
    const imagesDir = path.join(root, 'images');
    fs.mkdirSync(imagesDir, { recursive: true });
    fs.mkdirSync(backupsDir, { recursive: true });

    const conn = await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.4.0',
    });
    await seedDefaultSettings(conn.prisma);

    const call = async <T>(channel: string, payload?: unknown, ev = trustedEvent) => {
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`Missing handler ${channel}`);
      return (await fn(ev, payload)) as { ok: boolean; data?: T; error?: { code: string; message: string } };
    };

    // Unauthenticated & untrusted sender checks
    expect((await call('poshak:returns:list', {})).error?.code).toBe('UNAUTHORIZED');
    sessionStore.startSession({
      accountId: 'owner_1',
      email: 'owner@poshak.pk',
      event: trustedEvent,
    });
    expect((await call('poshak:returns:list', {}, untrustedEvent)).error?.code).toBe('FORBIDDEN_SENDER');

    // Seed catalog + variants + stock
    const cats = await listCategories(conn.prisma);
    const design = await createDesign(conn.prisma, imagesDir, {
      designCode: 'UI-3C',
      name: 'Silk Kurti',
      categoryId: cats[0].id,
    });
    const sizeS = await createSize(conn.prisma, { name: 'Small', code: 'S', sortOrder: 1 });
    const sizeM = await createSize(conn.prisma, { name: 'Medium', code: 'M', sortOrder: 2 });
    const color = await createColor(conn.prisma, { name: 'Teal', code: 'TEL' });
    const v1 = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeS.id,
      colorId: color.id,
      sellingPricePkr: '2000',
    });
    const v2 = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: sizeM.id,
      colorId: color.id,
      sellingPricePkr: '2500',
    });

    await receiveStock(
      conn.prisma,
      { variantId: v1.id, quantity: 5, costPerUnitPkr: '1200' },
      { actorId: 'owner_1', actorName: 'owner@poshak.pk' },
    );
    await receiveStock(
      conn.prisma,
      { variantId: v2.id, quantity: 5, costPerUnitPkr: '1500' },
      { actorId: 'owner_1', actorName: 'owner@poshak.pk' },
    );

    // Create POS sale of 3x v1 (6000 PKR)
    const saleRes = await call<{ sale: { id: string; invoiceNo: string; items: Array<{ id: string }> } }>(
      'poshak:sales:create',
      {
        clientRequestId: 'ui-3c-sale-1',
        amountReceivedPkr: '6000',
        items: [{ variantId: v1.id, quantity: 3 }],
      },
    );
    expect(saleRes.ok).toBe(true);
    const sale = saleRes.data!.sale;

    // 1. Load sale context via IPC
    const ctxRes = await call<{ saleId: string; items: Array<{ remainingReturnableQuantity: number }> }>(
      'poshak:returns:get-sale-context',
      { invoiceNo: sale.invoiceNo },
    );
    expect(ctxRes.ok).toBe(true);
    expect(ctxRes.data!.items[0].remainingReturnableQuantity).toBe(3);

    // 2. Partial DAMAGED return via IPC (1 unit -> 2000 PKR cash refund)
    const ret1 = await call<{ salesReturn: { id: string; settlementType: string; items: Array<{ damagedStockRecord: { id: string } | null }> } }>(
      'poshak:returns:create',
      {
        clientRequestId: 'ui-3c-ret-1',
        originalSaleId: sale.id,
        type: 'RETURN',
        reason: 'Damaged hem',
        returnItems: [{ originalSaleItemId: sale.items[0].id, quantity: 1, condition: 'DAMAGED' }],
      },
    );
    expect(ret1.ok).toBe(true);
    expect(ret1.data!.salesReturn.settlementType).toBe('CASH_REFUND');
    const damagedId = ret1.data!.salesReturn.items[0].damagedStockRecord!.id;

    // 3. Exchange via IPC (1x v1 -> 1x v2 with +500 PKR additional payment)
    const ex1 = await call<{ salesReturn: { id: string; settlementType: string; changeReturnedPaisa: string } }>(
      'poshak:returns:create',
      {
        clientRequestId: 'ui-3c-ex-1',
        originalSaleId: sale.id,
        type: 'EXCHANGE',
        reason: 'Size upgrade',
        returnItems: [{ originalSaleItemId: sale.items[0].id, quantity: 1, condition: 'SALEABLE' }],
        exchangeItems: [{ variantId: v2.id, quantity: 1 }],
        cashReceivedPkr: '1000',
      },
    );
    expect(ex1.ok).toBe(true);
    expect(ex1.data!.salesReturn.settlementType).toBe('CASH_ADDITIONAL_PAYMENT');
    expect(ex1.data!.salesReturn.changeReturnedPaisa).toBe('50000');

    // 4. Invalid quantity (>1 remaining) rejected
    const overRet = await call('poshak:returns:create', {
      originalSaleId: sale.id,
      type: 'RETURN',
      reason: 'Too many',
      returnItems: [{ originalSaleItemId: sale.items[0].id, quantity: 2, condition: 'SALEABLE' }],
    });
    expect(overRet.ok).toBe(false);
    expect(overRet.error?.code).toBe('RETURN_QUANTITY_EXCEEDED');

    // 5. Damaged stock transition via IPC
    const trRes = await call<{ status: string; transitions: unknown[] }>(
      'poshak:damaged-stock:transition',
      {
        damagedStockRecordId: damagedId,
        toStatus: 'RETURNED_TO_SUPPLIER',
        reason: 'Returned to Lahore supplier',
      },
    );
    expect(trRes.ok).toBe(true);
    expect(trRes.data!.status).toBe('RETURNED_TO_SUPPLIER');
    expect(trRes.data!.transitions).toHaveLength(2);

    // 6. Logout / session expiry blocks IPC until re-login
    sessionStore.invalidateSession();
    expect((await call('poshak:returns:list', {})).error?.code).toBe('UNAUTHORIZED');
    expect((await call('poshak:damaged-stock:list', {})).error?.code).toBe('UNAUTHORIZED');
  });
});
