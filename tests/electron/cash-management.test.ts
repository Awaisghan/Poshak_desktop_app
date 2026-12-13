import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { CashWorkspace } from '../../src/features/cash/CashWorkspace';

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
const { createSupplier } = require('../../electron/services/suppliers.service.cjs');
const {
  createPurchaseDraft,
  confirmPurchaseInvoice,
} = require('../../electron/services/purchases.service.cjs');
const { recordSupplierPayment } = require('../../electron/services/supplier-payables.service.cjs');
const {
  openCashSession,
  recordManualCashMovement,
  closeCashSession,
  getCurrentCashSession,
  listCashSessions,
} = require('../../electron/services/cash.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');
const DEV_URL = 'http://127.0.0.1:5173';
const ACTOR = { actorId: 'owner_1', actorName: 'owner@poshak.pk' };

describe('Phase 5 — Cash Management & Daily Cash Drawer (Schema, Auto-Hooks, Reconciliation, IPC & UI)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('tracks opening float, auto POS/supplier cash movements, manual in/out, idempotency, overdraw protection, closing variance, and immutability triggers', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-cash-'));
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
      appVersion: '0.7.0-cash',
    });
    await seedDefaultSettings(conn.prisma);

    // Seed product + stock + supplier + purchase invoice
    const cats = await listCategories(conn.prisma);
    const design = await createDesign(conn.prisma, imagesDir, {
      designCode: 'CSH-01',
      name: 'Silk 3pc Suit',
      categoryId: cats[0].id,
    });
    const size = await createSize(conn.prisma, { name: 'Medium', code: 'M', sortOrder: 1 });
    const color = await createColor(conn.prisma, { name: 'Gold', code: 'GLD' });
    const variant = await createVariant(conn.prisma, {
      designId: design.id,
      sizeId: size.id,
      colorId: color.id,
      sellingPricePkr: '4500',
    });
    await receiveStock(
      conn.prisma,
      { variantId: variant.id, quantity: 5, costPerUnitPkr: '2500' },
      ACTOR,
    );

    const sup = await createSupplier(conn.prisma, { name: 'Cash Test Supplier' }, ACTOR);
    const pDraft = await createPurchaseDraft(
      conn.prisma,
      {
        supplierId: sup.id,
        items: [{ variantId: variant.id, quantity: 4, unitCostPkr: '2500', discountPkr: '0' }],
      },
      ACTOR,
    );
    await confirmPurchaseInvoice(conn.prisma, { id: pDraft.id }, ACTOR);

    // 1. Cannot record manual cash movement while drawer is closed
    await expect(
      recordManualCashMovement(
        conn.prisma,
        { direction: 'IN', amountPkr: '500', reason: 'Closed test' },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'NO_OPEN_CASH_SESSION' });

    // 2. Open drawer with Rs. 5,000 float
    const opened = await openCashSession(
      conn.prisma,
      { openingFloatPkr: '5000', businessDate: '2026-12-10', openingNotes: 'Morning float' },
      ACTOR,
    );
    expect(opened.sessionNo).toBe('CSH-000001');
    expect(opened.status).toBe('OPEN');
    expect(opened.openingFloatPaisa).toBe('500000');

    // Cannot open a second concurrent drawer
    await expect(
      openCashSession(conn.prisma, { openingFloatPkr: '1000' }, ACTOR),
    ).rejects.toMatchObject({ code: 'CASH_SESSION_ALREADY_OPEN' });

    // 3. POS Cash Sale: 1 suit @ Rs. 4,500 (tendered Rs. 5,000, change Rs. 500 -> net cash IN = Rs. 4,500)
    await createSale(
      conn.prisma,
      {
        items: [{ variantId: variant.id, quantity: 1 }],
        amountReceivedPkr: '5000',
      },
      ACTOR,
    );

    // 4. Manual Cash In (+Rs. 1,000) with idempotent replay & key reuse rejection
    const in1 = await recordManualCashMovement(
      conn.prisma,
      { clientRequestId: 'cash-in-1', direction: 'IN', amountPkr: '1000', reason: 'Extra change' },
      ACTOR,
    );
    expect(in1.idempotentReplay).toBe(false);
    const in1Replay = await recordManualCashMovement(
      conn.prisma,
      { clientRequestId: 'cash-in-1', direction: 'IN', amountPkr: '1000', reason: 'Extra change' },
      ACTOR,
    );
    expect(in1Replay.idempotentReplay).toBe(true);
    await expect(
      recordManualCashMovement(
        conn.prisma,
        { clientRequestId: 'cash-in-1', direction: 'IN', amountPkr: '2000', reason: 'Mismatch' },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSE' });

    // 5. Manual Cash Out (-Rs. 2,000) & overdraw protection
    await recordManualCashMovement(
      conn.prisma,
      { direction: 'OUT', amountPkr: '2000', reason: 'Tea and counter supplies' },
      ACTOR,
    );
    await expect(
      recordManualCashMovement(
        conn.prisma,
        { direction: 'OUT', amountPkr: '99999', reason: 'Overdraw attempt' },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_DRAWER_CASH' });

    // 6. Supplier payments: Rs. 3,000 CASH (auto-deducts from drawer) + Rs. 2,000 BANK_TRANSFER (must NOT touch drawer!)
    await recordSupplierPayment(
      conn.prisma,
      { supplierId: sup.id, amountPkr: '3000', method: 'CASH', allocationMode: 'AUTO_FIFO' },
      ACTOR,
    );
    await recordSupplierPayment(
      conn.prisma,
      { supplierId: sup.id, amountPkr: '2000', method: 'BANK_TRANSFER', allocationMode: 'AUTO_FIFO' },
      ACTOR,
    );

    // Verify expected cash: 5,000 + 4,500 + 1,000 - 2,000 - 3,000 = 5,500 PKR (550,000 paisa)
    const cur = await getCurrentCashSession(conn.prisma);
    expect(cur.openSession?.expectedClosingPaisa).toBe('550000');
    expect(cur.openSession?.movements).toHaveLength(4); // POS + manual IN + manual OUT + supplier CASH (not bank transfer!)

    // 7. Close drawer with Rs. 5,450 counted -> -Rs. 50 shortage (-5,000 paisa)
    const closed = await closeCashSession(
      conn.prisma,
      { actualCountedPkr: '5450', closingNotes: 'Rs. 50 coin shortage' },
      ACTOR,
    );
    expect(closed.status).toBe('CLOSED');
    expect(closed.expectedClosingPaisa).toBe('550000');
    expect(closed.actualCountedPaisa).toBe('545000');
    expect(closed.variancePaisa).toBe('-5000');

    // 8. Verify immutability triggers on CLOSED CashSession & CashMovement
    expect(() =>
      conn.sqliteDb
        .prepare('UPDATE "CashSession" SET "actualCountedPaisa" = 550000 WHERE "id" = ?')
        .run(closed.id),
    ).toThrow(/CashSession can only transition once from OPEN to CLOSED/i);

    expect(() =>
      conn.sqliteDb
        .prepare('DELETE FROM "CashSession" WHERE "id" = ?')
        .run(closed.id),
    ).toThrow(/CashSession records cannot be deleted/i);

    expect(() =>
      conn.sqliteDb
        .prepare('UPDATE "CashMovement" SET "amountPaisa" = 1 WHERE "id" = ?')
        .run(in1.movement.id),
    ).toThrow(/CashMovement records are immutable/i);

    expect(() =>
      conn.sqliteDb
        .prepare(
          `INSERT INTO "CashMovement" ("id","cashSessionId","direction","category","amountPaisa","reason","actorId","actorName")
           VALUES ('cm_closed', ?, 'IN', 'MANUAL_CASH_IN', 100, 'After close', 'owner_1', 'owner@poshak.pk')`,
        )
        .run(closed.id),
    ).toThrow(/CashMovement can only be inserted into an OPEN CashSession/i);

    const history = await listCashSessions(conn.prisma);
    expect(history.items).toHaveLength(1);
    expect(conn.sqliteDb.pragma('foreign_key_check')).toEqual([]);
  });

  it('exposes narrow cash preload APIs, enforces IPC auth/Zod, and renders CashWorkspace cleanly', async () => {
    const preloadSource = fs.readFileSync(path.resolve('electron/preload.cjs'), 'utf8');
    expect(preloadSource).toContain('poshak:cash:current');
    expect(preloadSource).toContain('poshak:cash:open');
    expect(preloadSource).toContain('poshak:cash:movement');
    expect(preloadSource).toContain('poshak:cash:close');
    expect(preloadSource).toContain('poshak:cash:list');

    const html = renderToStaticMarkup(React.createElement(CashWorkspace));
    expect(html).toContain('Cash Management &amp; Daily Cash Drawer');
    expect(html).toContain('Cash Drawer Session History');

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-cash-ipc-'));
    tempDirs.push(root);
    const dbFile = path.join(root, 'data', 'poshak.db');
    const backupsDir = path.join(root, 'backups');
    fs.mkdirSync(backupsDir, { recursive: true });
    await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.7.0',
    });

    const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
    const sessionStore = createSessionStore();
    registerAllIpc({
      ipcMain: {
        handle: (channel: string, fn: (event: unknown, payload: unknown) => Promise<unknown>) => {
          handlers.set(channel, fn);
        },
      },
      app: { getVersion: () => '0.7.0', isPackaged: false },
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

    const unauth = (await handlers.get('poshak:cash:current')!(trustedEvent, undefined)) as {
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

    const cur = (await handlers.get('poshak:cash:current')!(trustedEvent, undefined)) as {
      ok: boolean;
      data?: { openSession: null };
    };
    expect(cur.ok).toBe(true);
    expect(cur.data?.openSession).toBeNull();

    const badPayload = (await handlers.get('poshak:cash:open')!(trustedEvent, {
      openingFloatPkr: '1000',
      actorId: 'spoofed',
    })) as { ok: boolean; error?: { code: string } };
    expect(badPayload.ok).toBe(false);
    expect(badPayload.error?.code).toBe('VALIDATION_ERROR');
  });
});
