import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { CustomersWorkspace } from '../../src/features/customers/CustomersWorkspace';
import { CustomerDetailView } from '../../src/features/customers/CustomerDetailView';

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

describe('Phase 4A Stage 3 — Customers, Udhaar, Credit POS & Mixed Returns UI + Preload IPC', () => {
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
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-4a-stage3-'));
    tempDirs.push(root);
    const logger = createLogger(path.join(root, 'logs'));

    registerAllIpc({
      ipcMain: {
        handle: (channel: string, fn: (event: unknown, payload: unknown) => Promise<unknown>) => {
          handlers.set(channel, fn);
        },
      },
      app: { getVersion: () => '0.5.0', isPackaged: false },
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

  it('exposes Phase 4A preload methods safely and renders Customer UI views without errors', () => {
    const preloadSource = fs.readFileSync(path.resolve('electron/preload.cjs'), 'utf8');
    expect(preloadSource).toContain('poshak:customers:list');
    expect(preloadSource).toContain('poshak:customers:archive');
    expect(preloadSource).toContain('poshak:customers:restore');
    expect(preloadSource).toContain('poshak:customers:receive-payment');
    expect(preloadSource).toContain('poshak:customers:reverse-payment');
    expect(preloadSource).toContain('poshak:customers:ledger');
    expect(preloadSource).toContain('poshak:customers:print-statement');
    expect(preloadSource).not.toContain('ipcRenderer.on');

    const wsHtml = renderToStaticMarkup(React.createElement(CustomersWorkspace));
    expect(wsHtml).toContain('Customer Directory &amp; Udhaar Accounts');
    expect(wsHtml).toContain('Add Customer');

    const detHtml = renderToStaticMarkup(
      React.createElement(CustomerDetailView, { customerId: 'c1', onBack: () => undefined }),
    );
    expect(detHtml).toContain('Loading customer ledger');
  });

  it('executes archive/restore, credit sale, advance, payment, mixed return, ledger, and session-invalidation IPC workflows', async () => {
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
      appVersion: '0.5.0',
    });
    await seedDefaultSettings(conn.prisma);

    const call = async <T>(channel: string, payload?: unknown, ev = trustedEvent) => {
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`Missing handler ${channel}`);
      return (await fn(ev, payload)) as { ok: boolean; data?: T; error?: { code: string; message: string } };
    };

    expect((await call('poshak:customers:list', {})).error?.code).toBe('UNAUTHORIZED');
    sessionStore.startSession({
      accountId: 'owner_1',
      email: 'owner@poshak.pk',
      event: trustedEvent,
    });
    expect((await call('poshak:customers:list', {}, untrustedEvent)).error?.code).toBe('FORBIDDEN_SENDER');

    const cats = await listCategories(conn.prisma);
    const design = await createDesign(conn.prisma, imagesDir, {
      designCode: 'UI-4A',
      name: 'Lawn Three Piece',
      categoryId: cats[0].id,
    });
    const size = await createSize(conn.prisma, { name: 'Medium', code: 'M', sortOrder: 1 });
    const color = await createColor(conn.prisma, { name: 'Maroon', code: 'MRN' });
    const v1 = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: size.id,
      colorId: color.id,
      sellingPricePkr: '5000',
    });
    await receiveStock(
      conn.prisma,
      { variantId: v1.id, quantity: 10, costPerUnitPkr: '3000' },
      { actorId: 'owner_1', actorName: 'owner@poshak.pk' },
    );

    // Create, archive, block credit sale, restore
    const cRes = await call<{ id: string; customerCode: string }>('poshak:customers:create', {
      name: 'Hina Fatima',
      phone: '03005556677',
    });
    expect(cRes.ok).toBe(true);
    const custId = cRes.data!.id;

    expect((await call('poshak:customers:archive', { id: custId })).ok).toBe(true);
    const blockedSale = await call('poshak:sales:create', {
      customerId: custId,
      isCreditSale: true,
      amountReceivedPkr: '0',
      items: [{ variantId: v1.id, quantity: 1 }],
    });
    expect(blockedSale.ok).toBe(false);
    expect(blockedSale.error?.code).toBe('CUSTOMER_INACTIVE');

    expect((await call('poshak:customers:restore', { id: custId })).ok).toBe(true);

    // Partial credit sale: 10,000 PKR total, 4,000 cash -> 6,000 credit due
    const saleRes = await call<{ sale: { id: string; items: Array<{ id: string }>; initialRemainingDuePaisa: string } }>(
      'poshak:sales:create',
      {
        clientRequestId: 'ui-4a-sale-1',
        customerId: custId,
        isCreditSale: true,
        amountReceivedPkr: '4000',
        items: [{ variantId: v1.id, quantity: 2 }],
      },
    );
    expect(saleRes.ok).toBe(true);
    expect(saleRes.data!.sale.initialRemainingDuePaisa).toBe('600000');

    // Receive payment 4,000 PKR -> remaining due = 2,000 PKR
    const payRes = await call<{ payment: { id: string } }>('poshak:customers:receive-payment', {
      clientRequestId: 'ui-4a-pay-1',
      customerId: custId,
      amountPkr: '4000',
      allocationMode: 'AUTO_FIFO',
    });
    expect(payRes.ok).toBe(true);

    // Mixed return of 1 unit (5,000 PKR) with 2,000 PKR due -> 2,000 credit + 3,000 cash refund!
    const retRes = await call<{ salesReturn: { settlementType: string; customerCreditPaisa: string; cashRefundPaisa: string } }>(
      'poshak:returns:create',
      {
        clientRequestId: 'ui-4a-ret-1',
        originalSaleId: saleRes.data!.sale.id,
        type: 'RETURN',
        reason: 'Mixed return via UI',
        refundSettlementMode: 'AUTO_CREDIT_THEN_CASH',
        returnItems: [{ originalSaleItemId: saleRes.data!.sale.items[0].id, quantity: 1, condition: 'SALEABLE' }],
      },
    );
    expect(retRes.ok).toBe(true);
    expect(retRes.data!.salesReturn.settlementType).toBe('MIXED_CREDIT_AND_CASH_REFUND');
    expect(retRes.data!.salesReturn.customerCreditPaisa).toBe('200000');
    expect(retRes.data!.salesReturn.cashRefundPaisa).toBe('300000');

    // Ledger statement closing balance = 0
    const ledgerRes = await call<{ closingBalancePaisa: string; items: unknown[] }>(
      'poshak:customers:ledger',
      { customerId: custId },
    );
    expect(ledgerRes.ok).toBe(true);
    expect(ledgerRes.data!.closingBalancePaisa).toBe('0');
    expect(ledgerRes.data!.items.length).toBe(4);

    // Logout / session invalidation blocks all customer IPC calls
    sessionStore.invalidateSession();
    expect((await call('poshak:customers:list', {})).error?.code).toBe('UNAUTHORIZED');
    expect((await call('poshak:customers:ledger', { customerId: custId })).error?.code).toBe('UNAUTHORIZED');
  });
});
