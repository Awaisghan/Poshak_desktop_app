import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { SuppliersView } from '../../src/features/suppliers/SuppliersView';
import { SupplierDetailView } from '../../src/features/suppliers/SupplierDetailView';
import { PurchaseReturnModal } from '../../src/features/suppliers/PurchaseReturnModal';
import {
  formatPaisaToDisplay,
  parsePkrInputToPaisa,
} from '../../src/features/suppliers/pkrFormat';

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

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');
const DEV_URL = 'http://127.0.0.1:5173';

describe('Phase 4B Stage 3 — Supplier Accounts, Payables, Advances, Purchase Returns & Ledger UI + Preload IPC', () => {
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
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-4b-stage3-'));
    tempDirs.push(root);
    const logger = createLogger(path.join(root, 'logs'));

    registerAllIpc({
      ipcMain: {
        handle: (channel: string, fn: (event: unknown, payload: unknown) => Promise<unknown>) => {
          handlers.set(channel, fn);
        },
      },
      app: { getVersion: () => '0.6.0', isPackaged: false },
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

  it('exposes narrow Phase 4B preload APIs safely, formats BigInt PKR without floats, and renders Supplier UI components cleanly', () => {
    const preloadSource = fs.readFileSync(path.resolve('electron/preload.cjs'), 'utf8');
    expect(preloadSource).toContain('poshak:suppliers:summary');
    expect(preloadSource).toContain('poshak:suppliers:archive');
    expect(preloadSource).toContain('poshak:suppliers:restore');
    expect(preloadSource).toContain('poshak:suppliers:record-payment');
    expect(preloadSource).toContain('poshak:suppliers:reverse-payment');
    expect(preloadSource).toContain('poshak:suppliers:apply-advance');
    expect(preloadSource).toContain('poshak:suppliers:allocate-return-credit');
    expect(preloadSource).toContain('poshak:suppliers:refund-advance');
    expect(preloadSource).toContain('poshak:suppliers:ledger');
    expect(preloadSource).toContain('poshak:suppliers:print-payment-receipt');
    expect(preloadSource).toContain('poshak:suppliers:print-statement');
    expect(preloadSource).toContain('poshak:purchase-returns:get-context');
    expect(preloadSource).toContain('poshak:purchase-returns:create');
    expect(preloadSource).not.toContain('ipcRenderer.on');

    // BigInt-safe PKR formatting & parsing
    expect(parsePkrInputToPaisa('25000')).toBe(2500000n);
    expect(parsePkrInputToPaisa('1250.50')).toBe(125050n);
    expect(parsePkrInputToPaisa('-100')).toBeNull();
    expect(parsePkrInputToPaisa('abc')).toBeNull();
    expect(formatPaisaToDisplay(2500000n)).toBe('Rs. 25,000');
    expect(formatPaisaToDisplay(-700050n)).toBe('-Rs. 7,000.50');

    // Render Supplier Directory
    const dirHtml = renderToStaticMarkup(React.createElement(SuppliersView));
    expect(dirHtml).toContain('Suppliers &amp; Payables Accounts');
    expect(dirHtml).toContain('Add Supplier');
    expect(dirHtml).toContain('Pending Payable Only');
    expect(dirHtml).toContain('Include Archived');

    // Render Supplier Detail View (initial loading state)
    const detailHtml = renderToStaticMarkup(
      React.createElement(SupplierDetailView, { supplierId: 'sup_1', onBack: () => undefined }),
    );
    expect(detailHtml).toContain('Loading supplier ledger');

    // Render Purchase Return Modal
    const modalHtml = renderToStaticMarkup(
      React.createElement(PurchaseReturnModal, {
        open: true,
        invoiceOptions: [{ id: 'inv_1', invoiceNo: 'PUR-000001', grandTotalPaisa: '2000000' }],
        onClose: () => undefined,
        onCreated: () => undefined,
      }),
    );
    expect(modalHtml).toContain('Return Stock to Supplier (Purchase Return)');
    expect(modalHtml).toContain('PUR-000001');
  });

  it('executes complete UI-backed IPC workflows: directory, archive/restore, payments, reversals, advances, mixed purchase returns, ledger, and session invalidation', async () => {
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
      appVersion: '0.6.0',
    });
    await seedDefaultSettings(conn.prisma);

    const call = async <T>(channel: string, payload?: unknown, ev = trustedEvent) => {
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`Missing handler ${channel}`);
      return (await fn(ev, payload)) as { ok: boolean; data?: T; error?: { code: string; message: string } };
    };

    // Unauthenticated & untrusted origin checks
    const unauth = await call('poshak:suppliers:summary');
    expect(unauth.ok).toBe(false);
    expect(unauth.error?.code).toBe('UNAUTHORIZED');

    sessionStore.startSession({
      accountId: 'owner_1',
      email: 'owner@poshak.pk',
      event: trustedEvent,
    });

    const untrusted = await call('poshak:suppliers:summary', undefined, untrustedEvent);
    expect(untrusted.ok).toBe(false);
    expect(untrusted.error?.code).toBe('FORBIDDEN_SENDER');

    // Seed catalog variant
    const cats = await listCategories(conn.prisma);
    const design = await createDesign(conn.prisma, imagesDir, {
      designCode: 'UI-4B-01',
      name: 'Cotton 3pc',
      categoryId: cats[0].id,
    });
    const size = await createSize(conn.prisma, { name: 'Large', code: 'L', sortOrder: 1 });
    const color = await createColor(conn.prisma, { name: 'Blue', code: 'BLU' });
    const variant = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: size.id,
      colorId: color.id,
      sellingPricePkr: '4500',
    });

    // 1. Create, search, archive & restore supplier
    const createSup = await call<{ id: string; supplierCode: string; name: string }>(
      'poshak:suppliers:create',
      { name: 'Sapphire Textile', phone: '03001234567' },
    );
    expect(createSup.ok).toBe(true);
    expect(createSup.data?.supplierCode).toBe('SUP-000001');
    const supId = createSup.data!.id;

    const searchByCode = await call<{ items: Array<{ id: string }> }>('poshak:suppliers:list', {
      search: 'SUP-000001',
    });
    expect(searchByCode.ok).toBe(true);
    expect(searchByCode.data?.items).toHaveLength(1);

    const archived = await call<{ isActive: boolean }>('poshak:suppliers:archive', { id: supId });
    expect(archived.ok).toBe(true);
    expect(archived.data?.isActive).toBe(false);

    const blockedPay = await call('poshak:suppliers:record-payment', {
      supplierId: supId,
      amountPkr: '5000',
      method: 'CASH',
    });
    expect(blockedPay.ok).toBe(false);
    expect(blockedPay.error?.code).toBe('SUPPLIER_ARCHIVED');

    const restored = await call<{ isActive: boolean }>('poshak:suppliers:restore', { id: supId });
    expect(restored.ok).toBe(true);
    expect(restored.data?.isActive).toBe(true);

    // 2. Create & confirm purchase invoice (10 * 2,000 = 20,000 PKR)
    const draft = await call<{ id: string }>('poshak:purchases:create-draft', {
      supplierId: supId,
      items: [{ variantId: variant.id, quantity: 10, unitCostPkr: '2000', discountPkr: '0' }],
    });
    expect(draft.ok).toBe(true);
    const confirmed = await call<{ id: string; invoiceNo: string; items: Array<{ id: string }> }>(
      'poshak:purchases:confirm',
      { id: draft.data!.id },
    );
    expect(confirmed.ok).toBe(true);
    const invId = confirmed.data!.id;

    // 3. Summary & payment with idempotent replay
    const sum1 = await call<{ totalNetPayablePaisa: string; suppliersWithPayableCount: number }>(
      'poshak:suppliers:summary',
    );
    expect(sum1.ok).toBe(true);
    expect(sum1.data?.totalNetPayablePaisa).toBe('2000000');
    expect(sum1.data?.suppliersWithPayableCount).toBe(1);

    const pay1 = await call<{
      payment: { id: string; paymentNo: string; allocations: Array<{ id: string }> };
      idempotentReplay: boolean;
    }>('poshak:suppliers:record-payment', {
      clientRequestId: 'ui-pay-1',
      supplierId: supId,
      amountPkr: '12000',
      method: 'BANK_TRANSFER',
      allocationMode: 'AUTO_FIFO',
    });
    expect(pay1.ok).toBe(true);
    expect(pay1.data?.idempotentReplay).toBe(false);

    const pay1Dup = await call<{ idempotentReplay: boolean }>('poshak:suppliers:record-payment', {
      clientRequestId: 'ui-pay-1',
      supplierId: supId,
      amountPkr: '12000',
      method: 'BANK_TRANSFER',
      allocationMode: 'AUTO_FIFO',
    });
    expect(pay1Dup.ok).toBe(true);
    expect(pay1Dup.data?.idempotentReplay).toBe(true);

    // 4. Advance deposit + apply advance + refund remaining
    const adv = await call<{ payment: { id: string } }>('poshak:suppliers:record-payment', {
      supplierId: supId,
      type: 'ADVANCE',
      amountPkr: '5000',
      method: 'CASH',
    });
    expect(adv.ok).toBe(true);

    const applyAdv = await call('poshak:suppliers:apply-advance', {
      supplierId: supId,
      sourcePaymentId: adv.data!.payment.id,
      targetPurchaseInvoiceId: invId,
      amountPkr: '3000',
    });
    expect(applyAdv.ok).toBe(true);

    const refAdv = await call('poshak:suppliers:refund-advance', {
      supplierId: supId,
      sourceType: 'PAYMENT',
      sourcePaymentId: adv.data!.payment.id,
      amountPkr: '2000',
      method: 'CASH',
      reason: 'Unused advance refunded',
    });
    expect(refAdv.ok).toBe(true);

    // 5. Purchase return context + mixed settlement return (3 * 2,000 = 6,000 PKR: 4,000 credit + 2,000 cash)
    const retCtx = await call<{
      items: Array<{ purchaseInvoiceItemId: string; eligibleReturnableQty: number; batches: Array<{ stockBatchId: string }> }>;
    }>('poshak:purchase-returns:get-context', { purchaseInvoiceId: invId });
    expect(retCtx.ok).toBe(true);
    expect(retCtx.data?.items[0].eligibleReturnableQty).toBe(10);

    const pret = await call<{
      purchaseReturn: { id: string; supplierCreditPaisa: string; cashRefundPaisa: string };
    }>('poshak:purchase-returns:create', {
      clientRequestId: 'ui-pret-1',
      originalPurchaseInvoiceId: invId,
      reason: 'Shade mismatch',
      items: [
        {
          originalPurchaseItemId: retCtx.data!.items[0].purchaseInvoiceItemId,
          quantity: 3,
          batchId: retCtx.data!.items[0].batches[0].stockBatchId,
        },
      ],
      cashRefundPkr: '2000',
      cashRefundMethod: 'CASH',
      autoAllocateToOriginalInvoice: true,
    });
    expect(pret.ok).toBe(true);
    expect(pret.data?.purchaseReturn.supplierCreditPaisa).toBe('400000');
    expect(pret.data?.purchaseReturn.cashRefundPaisa).toBe('200000');

    // 6. Ledger + reconciliation check
    const ledger = await call<{ items: Array<{ entryType: string }> }>('poshak:suppliers:ledger', {
      supplierId: supId,
    });
    expect(ledger.ok).toBe(true);
    expect(ledger.data!.items.length).toBeGreaterThanOrEqual(4);

    const rec = await call<{ isReconciled: boolean; ledgerPayableBalancePaisa: string }>(
      'poshak:suppliers:verify-reconciliation',
      { supplierId: supId },
    );
    expect(rec.ok).toBe(true);
    expect(rec.data?.isReconciled).toBe(true);
    // 20,000 invoice - 12,000 pay - 5,000 adv + 2,000 adv refund - 4,000 return credit = 1,000 PKR (100,000 paisa)
    expect(rec.data?.ledgerPayableBalancePaisa).toBe('100000');

    // 7. Logout invalidates session immediately
    sessionStore.invalidateSession();
    const afterLogout = await call('poshak:suppliers:ledger', { supplierId: supId });
    expect(afterLogout.ok).toBe(false);
    expect(afterLogout.error?.code).toBe('UNAUTHORIZED');
  });
});
