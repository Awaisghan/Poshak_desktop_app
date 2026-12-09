import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { isEditableOrModalElement } from '../../src/hooks/useBarcodeScanner';
import { formatPaisaToDisplay, tryParsePkrToPaisa } from '../../src/utils/currencyInput';
import { SuppliersView } from '../../src/features/suppliers/SuppliersView';
import { PurchasesWorkspace } from '../../src/features/purchases/PurchasesWorkspace';
import { PosWorkspace } from '../../src/features/pos/PosWorkspace';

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
const { generateInternalBarcode } = require('../../electron/services/barcodes.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');
const DEV_URL = 'http://127.0.0.1:5173';

describe('Stage 4 — Preload, IPC Security, End-to-End Workflows & UI Safety', () => {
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
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-stage4-'));
    tempDirs.push(root);
    const logger = createLogger(path.join(root, 'logs'));

    registerAllIpc({
      ipcMain: {
        handle: (channel: string, fn: (event: unknown, payload: unknown) => Promise<unknown>) => {
          handlers.set(channel, fn);
        },
      },
      app: { getVersion: () => '0.3.0', isPackaged: false },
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

  it('registers all preload Stage 4 channels and enforces auth, sender checks, and Zod validation', async () => {
    const { handlers, sessionStore, trustedEvent, untrustedEvent } = setupIpcHarness();

    const preloadSource = fs.readFileSync(path.resolve('electron/preload.cjs'), 'utf8');
    const invokedChannels = [...preloadSource.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map(
      (m) => m[1],
    );
    expect(invokedChannels.length).toBeGreaterThan(20);
    for (const ch of invokedChannels) {
      expect(handlers.has(ch)).toBe(true);
    }

    // Protected Stage 4 channels reject untrusted sender and unauthenticated calls
    for (const ch of [
      'poshak:suppliers:list',
      'poshak:suppliers:create',
      'poshak:purchases:list',
      'poshak:purchases:create-draft',
      'poshak:sales:create',
      'poshak:sales:list',
      'poshak:sales:print-receipt',
    ]) {
      const handler = handlers.get(ch)!;
      const badSender = (await handler(untrustedEvent, {})) as { ok: boolean; error: { code: string } };
      expect(badSender.ok).toBe(false);
      expect(badSender.error.code).toBe('FORBIDDEN_SENDER');

      const unauth = (await handler(trustedEvent, {})) as { ok: boolean; error: { code: string } };
      expect(unauth.ok).toBe(false);
      expect(unauth.error.code).toBe('UNAUTHORIZED');
    }

    // Authenticated Zod validation rejects invalid payloads
    sessionStore.startSession({
      accountId: 'owner_1',
      email: 'owner@poshak.pk',
      event: trustedEvent,
    });
    const badCreate = (await handlers.get('poshak:suppliers:create')!(trustedEvent, {
      name: '',
    })) as { ok: boolean; error: { code: string } };
    expect(badCreate.ok).toBe(false);
    expect(badCreate.error.code).toBe('VALIDATION_ERROR');
  });

  it('executes full IPC flow: supplier -> draft -> confirm -> stock update -> POS checkout -> idempotent replay', async () => {
    const { root, handlers, sessionStore, trustedEvent } = setupIpcHarness();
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
      designCode: 'E2E-01',
      name: 'E2E Suit',
      categoryId: cats[0].id,
    });
    const size = await createSize(conn.prisma, { name: 'Medium', code: 'M', sortOrder: 1 });
    const color = await createColor(conn.prisma, { name: 'Black', code: 'BLK' });
    const variant = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: size.id,
      colorId: color.id,
      sellingPricePkr: '4500',
    });
    const barcode = await generateInternalBarcode(conn.prisma, { variantId: variant.id });

    sessionStore.startSession({
      accountId: 'owner_1',
      email: 'owner@poshak.pk',
      event: trustedEvent,
    });

    const invoke = async <T,>(ch: string, payload?: unknown) =>
      (await handlers.get(ch)!(trustedEvent, payload)) as { ok: true; data: T };

    const sup = await invoke<{ id: string }>('poshak:suppliers:create', { name: 'Karachi Silks' });
    expect(sup.ok).toBe(true);

    const draft = await invoke<{ id: string; status: string }>('poshak:purchases:create-draft', {
      supplierId: sup.data.id,
      items: [{ variantId: variant.id, quantity: 3, unitCostPkr: '2500' }],
    });
    expect(draft.data.status).toBe('DRAFT');

    // Draft does not affect stock
    const lookupBefore = await invoke<{ availableQty: number }>('poshak:sales:lookup-barcode', {
      code: barcode.code,
    });
    expect(lookupBefore.data.availableQty).toBe(0);

    // Confirm updates stock to 3
    await invoke('poshak:purchases:confirm', { id: draft.data.id });
    const lookupAfter = await invoke<{ availableQty: number }>('poshak:sales:lookup-barcode', {
      code: barcode.code,
    });
    expect(lookupAfter.data.availableQty).toBe(3);

    // POS checkout + idempotent replay
    const checkoutPayload = {
      clientRequestId: 'e2e-pos-1',
      amountReceivedPkr: '5000',
      items: [{ variantId: variant.id, quantity: 1 }],
    };
    const sale1 = await invoke<{ sale: { id: string; invoiceNo: string }; idempotentReplay: boolean }>(
      'poshak:sales:create',
      checkoutPayload,
    );
    expect(sale1.data.idempotentReplay).toBe(false);
    expect(sale1.data.sale.invoiceNo).toBe('POS-000001');

    const saleReplay = await invoke<{ sale: { id: string }; idempotentReplay: boolean }>(
      'poshak:sales:create',
      checkoutPayload,
    );
    expect(saleReplay.data.idempotentReplay).toBe(true);
    expect(saleReplay.data.sale.id).toBe(sale1.data.sale.id);

    const lookupPostSale = await invoke<{ availableQty: number }>('poshak:sales:lookup-barcode', {
      code: barcode.code,
    });
    expect(lookupPostSale.data.availableQty).toBe(2);
  });

  it('validates UI currency helpers, scanner editable/modal exclusions, and SSR smoke renders', () => {
    expect(tryParsePkrToPaisa('4,500.50')).toBe(450050n);
    expect(tryParsePkrToPaisa('4,50')).toBeNull();
    expect(formatPaisaToDisplay(450050n)).toBe('PKR 4,500.50');

    // Scanner safety exclusions
    expect(isEditableOrModalElement({ tagName: 'INPUT' })).toBe(true);
    expect(isEditableOrModalElement({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isEditableOrModalElement({ tagName: 'SELECT' })).toBe(true);
    expect(isEditableOrModalElement({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(
      isEditableOrModalElement({
        tagName: 'DIV',
        closest: (sel: string) => (sel === '[role="dialog"]' ? {} : null),
      }),
    ).toBe(true);
    expect(
      isEditableOrModalElement({
        tagName: 'DIV',
        isContentEditable: false,
        getAttribute: () => null,
        closest: () => null,
      }),
    ).toBe(false);

    // SSR smoke renders for all 3 new Stage 4 workspaces
    expect(renderToStaticMarkup(React.createElement(SuppliersView))).toContain('Suppliers');
    expect(renderToStaticMarkup(React.createElement(PurchasesWorkspace))).toContain('Purchase Invoices');
    expect(renderToStaticMarkup(React.createElement(PosWorkspace))).toContain('POS Checkout');
  });
});
