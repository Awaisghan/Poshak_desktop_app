import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { ExpensesWorkspace } from '../../src/features/expenses/ExpensesWorkspace';

const require = createRequire(import.meta.url);
const { initDatabase, closeDatabase } = require('../../electron/db/client.cjs');
const { seedDefaultSettings } = require('../../electron/db/seed.cjs');
const { createLogger } = require('../../electron/utils/logger.cjs');
const { createSessionStore } = require('../../electron/services/session.service.cjs');
const { registerAllIpc } = require('../../electron/ipc/index.cjs');
const {
  openCashSession,
  closeCashSession,
  getCurrentCashSession,
  getCashSession,
} = require('../../electron/services/cash.service.cjs');
const {
  listExpenseCategories,
  createExpenseCategory,
  updateExpenseCategory,
  createExpense,
  voidExpense,
  listExpenses,
} = require('../../electron/services/expenses.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');
const DEV_URL = 'http://127.0.0.1:5173';
const ACTOR = { actorId: 'owner_1', actorName: 'owner@poshak.pk' };

describe('Phase 6 — Shop Expenses (Categories, Cash Drawer Linkage, Voiding, Triggers, IPC & UI)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('manages categories, auto-syncs CASH expenses and voids with open cash drawer, enforces idempotency and immutability triggers', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-exp-'));
    tempDirs.push(root);
    const dbFile = path.join(root, 'data', 'poshak.db');
    const backupsDir = path.join(root, 'backups');
    fs.mkdirSync(backupsDir, { recursive: true });

    const conn = await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.8.0-expenses',
    });
    await seedDefaultSettings(conn.prisma);

    // 1. Default seeded categories exist
    const seeded = await listExpenseCategories(conn.prisma);
    expect(seeded.length).toBe(9);
    const rentCat = seeded.find((c: { name: string }) => c.name === 'Shop Rent');
    const utilCat = seeded.find((c: { name: string }) => c.name === 'Electricity & Utilities');
    expect(rentCat).toBeTruthy();
    expect(utilCat).toBeTruthy();

    // Custom category + duplicate rejection + archive restriction
    const custom = await createExpenseCategory(conn.prisma, { name: 'Internet & Wi-Fi' }, ACTOR);
    await expect(
      createExpenseCategory(conn.prisma, { name: '  internet & wi-fi  ' }, ACTOR),
    ).rejects.toMatchObject({ code: 'DUPLICATE_CATEGORY' });

    await updateExpenseCategory(conn.prisma, { id: custom.id, isActive: false }, ACTOR);
    await expect(
      createExpense(
        conn.prisma,
        { categoryId: custom.id, amountPkr: '3000', description: 'Wi-Fi bill' },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'CATEGORY_ARCHIVED' });

    // 2. Record an off-drawer CASH expense BEFORE any drawer is open
    const offDrawerExp = await createExpense(
      conn.prisma,
      {
        categoryId: utilCat.id,
        amountPkr: '1200',
        paymentMethod: 'CASH',
        description: 'Off-drawer owner pocket cash expense',
      },
      ACTOR,
    );

    // Open cash drawer #1 with Rs. 20,000 float
    const drawer1 = await openCashSession(conn.prisma, { openingFloatPkr: '20000' }, ACTOR);

    // Voiding off-drawer expense while drawer #1 is OPEN must NOT inject fake Cash In into drawer #1!
    await voidExpense(conn.prisma, { id: offDrawerExp.expense.id, reason: 'Off-drawer void test' }, ACTOR);
    let drawer = await getCurrentCashSession(conn.prisma);
    expect(drawer.openSession?.expectedClosingPaisa).toBe('2000000');
    expect(drawer.openSession?.movements).toHaveLength(0);

    // Overdraw protection: CASH expense > open drawer expected balance rejected!
    await expect(
      createExpense(
        conn.prisma,
        {
          categoryId: utilCat.id,
          amountPkr: '25000',
          paymentMethod: 'CASH',
          description: 'Exceeds drawer cash',
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_DRAWER_CASH' });

    // 3. Record CASH expense (Rs. 4,500 electricity) in drawer #1 + idempotent replay
    const exp1 = await createExpense(
      conn.prisma,
      {
        clientRequestId: 'exp-req-1',
        categoryId: utilCat.id,
        amountPkr: '4500',
        paymentMethod: 'CASH',
        paidTo: 'LESCO',
        description: 'December electricity bill',
      },
      ACTOR,
    );
    expect(exp1.idempotentReplay).toBe(false);
    expect(exp1.expense.expenseNo).toBe('EXP-000002');

    const exp1Replay = await createExpense(
      conn.prisma,
      {
        clientRequestId: 'exp-req-1',
        categoryId: utilCat.id,
        amountPkr: '4500',
        paymentMethod: 'CASH',
        paidTo: 'LESCO',
        description: 'December electricity bill',
      },
      ACTOR,
    );
    expect(exp1Replay.idempotentReplay).toBe(true);
    expect(exp1Replay.expense.id).toBe(exp1.expense.id);

    await expect(
      createExpense(
        conn.prisma,
        {
          clientRequestId: 'exp-req-1',
          categoryId: utilCat.id,
          amountPkr: '5000',
          paymentMethod: 'CASH',
          description: 'Changed amount',
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSE' });

    // 4. Record BANK_TRANSFER expense (Rs. 35,000 rent) -> must NOT touch cash drawer!
    const exp2 = await createExpense(
      conn.prisma,
      {
        categoryId: rentCat.id,
        amountPkr: '35000',
        paymentMethod: 'BANK_TRANSFER',
        paidTo: 'Market Landlord',
        referenceNo: 'IBFT-7788',
        description: 'December shop rent',
      },
      ACTOR,
    );
    expect(exp2.expense.expenseNo).toBe('EXP-000003');

    // Cash drawer #1 expected = 20,000 - 4,500 = 15,500 PKR (rent did NOT touch drawer!)
    drawer = await getCurrentCashSession(conn.prisma);
    expect(drawer.openSession?.expectedClosingPaisa).toBe('1550000');

    // Also record a second CASH expense (Rs. 1,500) in drawer #1 that will be voided AFTER drawer #1 is CLOSED
    const expClosedSession = await createExpense(
      conn.prisma,
      {
        categoryId: utilCat.id,
        amountPkr: '1500',
        paymentMethod: 'CASH',
        description: 'Drawer 1 cash expense to void after close',
      },
      ACTOR,
    );

    // Summary check: total active = 41,000 PKR (6,000 cash + 35,000 bank)
    let listRes = await listExpenses(conn.prisma);
    expect(listRes.summary.totalActivePaisa).toBe('4100000');
    expect(listRes.summary.cashActivePaisa).toBe('600000');
    expect(listRes.summary.nonCashActivePaisa).toBe('3500000');
    expect(listRes.summary.activeCount).toBe(3);

    // 5. Void CASH expense exp1 while drawer #1 is STILL OPEN -> preserves original movement & appends ExpenseVoid IN in drawer #1!
    const voided = await voidExpense(
      conn.prisma,
      { id: exp1.expense.id, reason: 'Duplicate utility entry' },
      ACTOR,
    );
    expect(voided.status).toBe('VOIDED');

    drawer = await getCurrentCashSession(conn.prisma);
    expect(drawer.openSession?.expectedClosingPaisa).toBe('1850000'); // 20,000 - 4,500 - 1,500 + 4,500 = 18,500 PKR

    // Close drawer #1 (counted 18,500), then open drawer #2 (float 10,000)
    await closeCashSession(conn.prisma, { actualCountedPkr: '18500' }, ACTOR);
    await openCashSession(conn.prisma, { openingFloatPkr: '10000' }, ACTOR);

    // Void expClosedSession (which belonged to CLOSED drawer #1) while drawer #2 is OPEN:
    // - MUST NOT inject automatic Cash In into drawer #2!
    // - MUST preserve drawer #1's historical record & original CashMovement untouched!
    await voidExpense(
      conn.prisma,
      { id: expClosedSession.expense.id, reason: 'Voided next day after drawer 1 closed' },
      ACTOR,
    );
    const drawer2State = await getCurrentCashSession(conn.prisma);
    expect(drawer2State.openSession?.expectedClosingPaisa).toBe('1000000'); // Untouched!
    expect(drawer2State.openSession?.movements).toHaveLength(0);

    const drawer1Historic = await getCashSession(conn.prisma, { id: drawer1.id });
    expect(drawer1Historic.status).toBe('CLOSED');
    expect(drawer1Historic.expectedClosingPaisa).toBe('1850000');
    expect(drawer1Historic.movements.some((m: { referenceId: string | null }) => m.referenceId === expClosedSession.expense.id)).toBe(true);

    listRes = await listExpenses(conn.prisma);
    expect(listRes.summary.totalActivePaisa).toBe('3500000');
    expect(listRes.summary.activeCount).toBe(1);
    expect(listRes.summary.voidedCount).toBe(3);

    // Double void rejected
    await expect(
      voidExpense(conn.prisma, { id: exp1.expense.id, reason: 'Again' }, ACTOR),
    ).rejects.toMatchObject({ code: 'EXPENSE_ALREADY_VOIDED' });

    // 6. SQLite immutability triggers block DELETE and UPDATE on VOIDED or core fields
    expect(() =>
      conn.sqliteDb.prepare('DELETE FROM "Expense" WHERE "id" = ?').run(exp2.expense.id),
    ).toThrow(/Expense records cannot be deleted/i);

    expect(() =>
      conn.sqliteDb
        .prepare('UPDATE "Expense" SET "amountPaisa" = 1 WHERE "id" = ?')
        .run(exp2.expense.id),
    ).toThrow(/Expense records can only transition once from ACTIVE to VOIDED/i);

    expect(conn.sqliteDb.pragma('foreign_key_check')).toEqual([]);
  });

  it('exposes narrow expenses preload APIs, enforces IPC auth/Zod, and renders ExpensesWorkspace cleanly', async () => {
    const preloadSource = fs.readFileSync(path.resolve('electron/preload.cjs'), 'utf8');
    expect(preloadSource).toContain('poshak:expenses:categories:list');
    expect(preloadSource).toContain('poshak:expenses:list');
    expect(preloadSource).toContain('poshak:expenses:create');
    expect(preloadSource).toContain('poshak:expenses:void');

    const html = renderToStaticMarkup(React.createElement(ExpensesWorkspace));
    expect(html).toContain('Shop Expenses');
    expect(html).toContain('Record Expense');

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-exp-ipc-'));
    tempDirs.push(root);
    const dbFile = path.join(root, 'data', 'poshak.db');
    const backupsDir = path.join(root, 'backups');
    fs.mkdirSync(backupsDir, { recursive: true });
    await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.8.0',
    });

    const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
    const sessionStore = createSessionStore();
    registerAllIpc({
      ipcMain: {
        handle: (channel: string, fn: (event: unknown, payload: unknown) => Promise<unknown>) => {
          handlers.set(channel, fn);
        },
      },
      app: { getVersion: () => '0.8.0', isPackaged: false },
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

    const unauth = (await handlers.get('poshak:expenses:list')!(trustedEvent, undefined)) as {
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

    const catsRes = (await handlers.get('poshak:expenses:categories:list')!(
      trustedEvent,
      undefined,
    )) as { ok: boolean; data?: unknown[] };
    expect(catsRes.ok).toBe(true);
    expect(catsRes.data?.length).toBe(9);

    const badPayload = (await handlers.get('poshak:expenses:create')!(trustedEvent, {
      categoryId: 'expcat_rent',
      amountPkr: '1000',
      description: 'Test',
      actorId: 'spoofed',
    })) as { ok: boolean; error?: { code: string } };
    expect(badPayload.ok).toBe(false);
    expect(badPayload.error?.code).toBe('VALIDATION_ERROR');
  });
});
