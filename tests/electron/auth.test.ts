import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { initDatabase, closeDatabase } = require('../../electron/db/client.cjs');
const { seedDefaultSettings } = require('../../electron/db/seed.cjs');
const { createSessionStore } = require('../../electron/services/session.service.cjs');
const {
  getAuthStatus,
  setupOwner,
  loginOwner,
  logoutOwner,
  changeOwnerPassword,
  validatePasswordPolicy,
} = require('../../electron/services/auth.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');
const VALID_PASSWORD = 'Poshak@2026Owner!';
const NEW_PASSWORD = 'Poshak@2027Updated!';

describe('electron/services/auth & session', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  async function setupDb() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-auth-test-'));
    tempDirs.push(root);
    const { prisma } = await initDatabase({
      dbFile: path.join(root, 'data', 'poshak.db'),
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir: path.join(root, 'backups'),
      appVersion: '0.1.0',
    });
    await seedDefaultSettings(prisma);
    return { root, prisma };
  }

  const trustedEvent = { sender: { id: 10 }, senderFrame: { routingId: 20 } };

  it('enforces password policy including 12-char min and 72-byte UTF-8 bcrypt limit', () => {
    expect(() => validatePasswordPolicy('Short1!')).toThrow('at least 12 characters');
    expect(() => validatePasswordPolicy('alllowercase123!')).toThrow('uppercase');
    expect(() => validatePasswordPolicy('ALLUPPERCASE123!')).toThrow('lowercase');
    expect(() => validatePasswordPolicy('NoNumbersOrSymbols')).toThrow('number or special');
    expect(() => validatePasswordPolicy('ValidPass123\0!')).toThrow('unsupported');

    // 25 four-byte emojis + prefix exceeds 72 UTF-8 bytes even if character length looks modest
    const over72Bytes = 'Valid1!' + '😀'.repeat(20);
    expect(() => validatePasswordPolicy(over72Bytes)).toThrow('72 UTF-8 bytes');

    expect(validatePasswordPolicy(VALID_PASSWORD)).toBe(VALID_PASSWORD);
  });

  it('creates first owner atomically, normalizes email, hashes password, and blocks simultaneous setup', async () => {
    const { prisma } = await setupDb();
    const sessionStore = createSessionStore();

    const initialStatus = await getAuthStatus(prisma, sessionStore);
    expect(initialStatus.isSetupComplete).toBe(false);
    expect(initialStatus.authenticated).toBe(false);

    const [resA, resB] = await Promise.allSettled([
      setupOwner(prisma, sessionStore, {
        email: '  Owner@Poshak.PK ',
        password: VALID_PASSWORD,
        confirmPassword: VALID_PASSWORD,
        event: trustedEvent,
      }),
      setupOwner(prisma, sessionStore, {
        email: 'second@poshak.pk',
        password: VALID_PASSWORD,
        confirmPassword: VALID_PASSWORD,
        event: trustedEvent,
      }),
    ]);

    const fulfilled = [resA, resB].filter((r) => r.status === 'fulfilled');
    const rejected = [resA, resB].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const account = await prisma.ownerAccount.findFirst();
    expect(account?.email).toBe('owner@poshak.pk');
    expect(account?.passwordHash).toMatch(/^\$2[aby]\$12\$/);
    expect(account?.passwordHash).not.toBe(VALID_PASSWORD);
  });

  it('supports valid/invalid login, persistent progressive lockout, and session binding', async () => {
    const { prisma } = await setupDb();
    const sessionStore = createSessionStore();

    await setupOwner(prisma, sessionStore, {
      email: 'owner@poshak.pk',
      password: VALID_PASSWORD,
      confirmPassword: VALID_PASSWORD,
      event: trustedEvent,
    });
    await logoutOwner(prisma, sessionStore);
    expect(sessionStore.getSession()).toBeNull();

    const baseTime = new Date('2026-12-07T10:00:00.000Z');

    // 3 failed attempts trigger 15s persistent lockout
    for (let i = 0; i < 3; i += 1) {
      await expect(
        loginOwner(prisma, sessionStore, {
          email: 'owner@poshak.pk',
          password: 'WrongPassword123!',
          event: trustedEvent,
          now: baseTime,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' });
    }

    // Even with a fresh session store (simulating app restart), lockout persists
    const restartedSessionStore = createSessionStore();
    await expect(
      loginOwner(prisma, restartedSessionStore, {
        email: 'owner@poshak.pk',
        password: VALID_PASSWORD,
        event: trustedEvent,
        now: new Date(baseTime.getTime() + 5_000),
      }),
    ).rejects.toMatchObject({ code: 'ACCOUNT_LOCKED' });

    // After lockout expires, valid login succeeds and resets failed attempts
    const loggedIn = await loginOwner(prisma, restartedSessionStore, {
      email: 'OWNER@POSHAK.PK',
      password: VALID_PASSWORD,
      event: trustedEvent,
      now: new Date(baseTime.getTime() + 20_000),
    });
    expect(loggedIn.email).toBe('owner@poshak.pk');
    expect(restartedSessionStore.isAuthorizedEvent(trustedEvent)).toBe(true);
    expect(
      restartedSessionStore.isAuthorizedEvent({ sender: { id: 999 }, senderFrame: { routingId: 20 } }),
    ).toBe(false);

    // Window destruction invalidates bound session
    restartedSessionStore.invalidateForWebContents(10);
    expect(restartedSessionStore.getSession()).toBeNull();
  });

  it('preserves auth status across same-window reload while rejecting stale frames', async () => {
    const { prisma } = await setupDb();
    const sessionStore = createSessionStore();

    const initialEvent = { sender: { id: 12 }, senderFrame: { routingId: 3 } };
    await setupOwner(prisma, sessionStore, {
      email: 'owner@poshak.pk',
      password: VALID_PASSWORD,
      confirmPassword: VALID_PASSWORD,
      event: initialEvent,
    });

    // Simulate Ctrl+R: same webContents (12), new main frame (routingId=8)
    sessionStore.rebindMainFrame({ webContentsId: 12, frameRoutingId: 8 });

    const reloadedEvent = { sender: { id: 12 }, senderFrame: { routingId: 8 } };
    const reloadedStatus = await getAuthStatus(prisma, sessionStore, reloadedEvent);
    expect(reloadedStatus.authenticated).toBe(true);
    expect(reloadedStatus.user?.email).toBe('owner@poshak.pk');

    // Old frame (routingId=3) is no longer reported as authenticated
    const staleStatus = await getAuthStatus(prisma, sessionStore, initialEvent);
    expect(staleStatus.authenticated).toBe(false);
    expect(staleStatus.user).toBeNull();

    // Logout still invalidates session
    await logoutOwner(prisma, sessionStore);
    const afterLogout = await getAuthStatus(prisma, sessionStore, reloadedEvent);
    expect(afterLogout.authenticated).toBe(false);
  });

  it('requires current password to change password, invalidates session, and records safe audit logs', async () => {
    const { prisma } = await setupDb();
    const sessionStore = createSessionStore();

    await setupOwner(prisma, sessionStore, {
      email: 'owner@poshak.pk',
      password: VALID_PASSWORD,
      confirmPassword: VALID_PASSWORD,
      event: trustedEvent,
    });

    await expect(
      changeOwnerPassword(prisma, sessionStore, {
        currentPassword: 'WrongCurrentPassword1!',
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });

    const changed = await changeOwnerPassword(prisma, sessionStore, {
      currentPassword: VALID_PASSWORD,
      newPassword: NEW_PASSWORD,
      confirmPassword: NEW_PASSWORD,
    });
    expect(changed.requireFreshLogin).toBe(true);
    expect(sessionStore.getSession()).toBeNull();

    // Fresh login with new password succeeds
    await loginOwner(prisma, sessionStore, {
      email: 'owner@poshak.pk',
      password: NEW_PASSWORD,
      event: trustedEvent,
    });
    expect(sessionStore.getSession()?.email).toBe('owner@poshak.pk');

    // Verify audit logs contain auth events and zero secrets
    const logs = await prisma.auditLog.findMany({ orderBy: { createdAt: 'asc' } });
    const actions = logs.map((l: { action: string }) => l.action);
    expect(actions).toContain('OWNER_SETUP_COMPLETED');
    expect(actions).toContain('PASSWORD_CHANGED');
    expect(actions).toContain('LOGIN_SUCCEEDED');

    const serializedAll = JSON.stringify(logs);
    expect(serializedAll).not.toContain(VALID_PASSWORD);
    expect(serializedAll).not.toContain(NEW_PASSWORD);
    expect(serializedAll).not.toContain('$2a$12$');
    expect(serializedAll).not.toContain('$2b$12$');
  });

  it('preserves existing AppSetting and AuditLog data when migrating from init to add_owner_account', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-auth-mig-'));
    tempDirs.push(root);

    const partialMigrations = path.join(root, 'migrations');
    fs.mkdirSync(path.join(partialMigrations, '20261206193515_init'), { recursive: true });
    fs.copyFileSync(
      path.join(PROJECT_MIGRATIONS_DIR, '20261206193515_init', 'migration.sql'),
      path.join(partialMigrations, '20261206193515_init', 'migration.sql'),
    );

    const dbFile = path.join(root, 'data', 'poshak.db');
    const backupsDir = path.join(root, 'backups');

    const firstConn = await initDatabase({
      dbFile,
      migrationsDir: partialMigrations,
      backupsDir,
      appVersion: '0.1.0',
    });
    await firstConn.prisma.appSetting.create({
      data: { key: 'shop.name', value: 'Mehran Poshak' },
    });
    await firstConn.prisma.auditLog.create({
      data: { action: 'PRE_AUTH_EVENT', entityType: 'System', entityId: null },
    });
    await closeDatabase();

    // Now copy the add_owner_account migration and re-initialize
    const secondMigDir = path.join(partialMigrations, '20261206200330_add_owner_account');
    fs.mkdirSync(secondMigDir, { recursive: true });
    fs.copyFileSync(
      path.join(PROJECT_MIGRATIONS_DIR, '20261206200330_add_owner_account', 'migration.sql'),
      path.join(secondMigDir, 'migration.sql'),
    );

    const upgradedConn = await initDatabase({
      dbFile,
      migrationsDir: partialMigrations,
      backupsDir,
      appVersion: '0.1.1',
    });

    const setting = await upgradedConn.prisma.appSetting.findUnique({ where: { key: 'shop.name' } });
    const preAudit = await upgradedConn.prisma.auditLog.findFirst({
      where: { action: 'PRE_AUTH_EVENT' },
    });
    expect(setting?.value).toBe('Mehran Poshak');
    expect(preAudit).not.toBeNull();
  });
});
