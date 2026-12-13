import fs from 'fs';
import os from 'os';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRequire } from 'module';
import { afterEach, describe, expect, it } from 'vitest';
import { BackupsWorkspace } from '../../src/features/backups/BackupsWorkspace';

const require = createRequire(import.meta.url);
const { resolveAppPaths, ensureAppDirectories } = require('../../electron/utils/paths.cjs');
const { initDatabase, closeDatabase, getDatabase } = require('../../electron/db/client.cjs');
const { setupOwner } = require('../../electron/services/auth.service.cjs');
const { createSessionStore } = require('../../electron/services/session.service.cjs');
const { createIpcRegistrar } = require('../../electron/utils/ipc.cjs');
const { registerBackupsIpc } = require('../../electron/ipc/backups.ipc.cjs');
const {
  listBackups,
  createLocalBackup,
  verifyLocalBackup,
  exportLocalBackup,
  restoreLocalBackup,
  deleteLocalBackup,
} = require('../../electron/services/backup.service.cjs');

const MIGRATIONS_DIR = path.resolve('prisma/migrations');
const tempDirs: string[] = [];

afterEach(async () => {
  await closeDatabase();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Local Backups & Safe Restore (Service, Security, IPC & UI)', () => {
  it('creates verified workspace backups, detects tampering, exports to folder, restores with password verification, and blocks path traversal', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-backups-'));
    tempDirs.push(root);
    const appPaths = resolveAppPaths(root);
    ensureAppDirectories(appPaths);

    // Seed a sample product image
    const sampleImage = path.join(appPaths.imagesDir, 'design-1.jpg');
    fs.writeFileSync(sampleImage, 'original-image-bytes', 'utf8');

    const conn = await initDatabase({
      dbFile: appPaths.dbFile,
      migrationsDir: MIGRATIONS_DIR,
      backupsDir: appPaths.backupsDir,
      appVersion: '0.1.0',
    });

    const sessionStore = createSessionStore();
    await setupOwner(conn.prisma, sessionStore, {
      email: 'owner@poshak.pk',
      password: 'BackupPassword123!',
      confirmPassword: 'BackupPassword123!',
    });
    const owner = await conn.prisma.ownerAccount.findFirstOrThrow();

    // Seed initial setting before backup
    await conn.prisma.appSetting.upsert({
      where: { key: 'shop.name' },
      create: { key: 'shop.name', value: 'POSHAK BEFORE BACKUP' },
      update: { value: 'POSHAK BEFORE BACKUP' },
    });

    // 1. Create backup
    const created = await createLocalBackup({
      sqliteDb: conn.sqliteDb,
      prisma: conn.prisma,
      appPaths,
      appVersion: '0.1.0',
      actorId: owner.id,
      note: 'Evening shop backup',
    });

    expect(created.name).toMatch(/^poshak-backup-/);
    expect(created.kind).toBe('WORKSPACE_BUNDLE');
    expect(created.imageCount).toBe(1);
    expect(created.sizeBytes).toBeGreaterThan(0);

    // 2. List & Verify
    const listed = listBackups({ backupsDir: appPaths.backupsDir, dbFile: appPaths.dbFile });
    expect(listed.items.some((b: { name: string }) => b.name === created.name)).toBe(true);

    const verified = verifyLocalBackup({
      backupsDir: appPaths.backupsDir,
      backupName: created.name,
    });
    expect(verified.valid).toBe(true);
    expect(verified.imageCount).toBe(1);

    // 3. Export to USB/external folder
    const usbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-usb-'));
    tempDirs.push(usbDir);
    const exported = await exportLocalBackup({
      backupsDir: appPaths.backupsDir,
      backupName: created.name,
      destDir: usbDir,
      prisma: conn.prisma,
      actorId: owner.id,
    });
    expect(fs.existsSync(path.join(exported.exportedPath, 'poshak.db'))).toBe(true);
    expect(fs.existsSync(path.join(exported.exportedPath, 'images', 'design-1.jpg'))).toBe(true);

    // 4. Modify active DB & image after backup
    await conn.prisma.appSetting.update({
      where: { key: 'shop.name' },
      data: { value: 'POSHAK AFTER BACKUP' },
    });
    fs.writeFileSync(sampleImage, 'modified-after-backup', 'utf8');

    // 5. Reject restore with wrong password
    await expect(
      restoreLocalBackup({
        backupsDir: appPaths.backupsDir,
        backupName: created.name,
        password: 'WrongPassword123!',
        actorId: owner.id,
        prisma: conn.prisma,
        appPaths,
        migrationsDir: MIGRATIONS_DIR,
        appVersion: '0.1.0',
        closeConnections: closeDatabase,
        reopenConnections: initDatabase,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });

    // 6. Restore with valid password -> restores both DB and image!
    const restored = await restoreLocalBackup({
      backupsDir: appPaths.backupsDir,
      backupName: created.name,
      password: 'BackupPassword123!',
      actorId: owner.id,
      prisma: conn.prisma,
      appPaths,
      migrationsDir: MIGRATIONS_DIR,
      appVersion: '0.1.0',
      closeConnections: closeDatabase,
      reopenConnections: initDatabase,
    });
    expect(restored.restored).toBe(true);
    expect(restored.requiresRelogin).toBe(true);

    const reopened = getDatabase();
    const setting = await reopened.prisma.appSetting.findUnique({ where: { key: 'shop.name' } });
    expect(setting?.value).toBe('POSHAK BEFORE BACKUP');
    expect(fs.readFileSync(sampleImage, 'utf8')).toBe('original-image-bytes');

    // 7. Tampering detection: alter an image inside the backup bundle
    fs.writeFileSync(
      path.join(appPaths.backupsDir, created.name, 'images', 'design-1.jpg'),
      'tampered-bytes',
      'utf8',
    );
    const tamperedCheck = verifyLocalBackup({
      backupsDir: appPaths.backupsDir,
      backupName: created.name,
    });
    expect(tamperedCheck.valid).toBe(false);

    // 8. Path traversal blocked
    expect(() =>
      verifyLocalBackup({ backupsDir: appPaths.backupsDir, backupName: '../outside' }),
    ).toThrow(/Invalid backup name/);

    // 9. Delete backup
    const deleted = await deleteLocalBackup({
      backupsDir: appPaths.backupsDir,
      backupName: created.name,
      prisma: reopened.prisma,
      actorId: owner.id,
    });
    expect(deleted.deleted).toBe(true);
  });

  it('exposes narrow backups preload APIs, enforces IPC auth/Zod/session invalidation, and renders BackupsWorkspace cleanly', async () => {
    const preloadSource = fs.readFileSync(path.resolve('electron/preload.cjs'), 'utf8');
    expect(preloadSource).toContain('poshak:backups:list');
    expect(preloadSource).toContain('poshak:backups:create');
    expect(preloadSource).toContain('poshak:backups:verify');
    expect(preloadSource).toContain('poshak:backups:export');
    expect(preloadSource).toContain('poshak:backups:open-folder');
    expect(preloadSource).toContain('poshak:backups:restore');
    expect(preloadSource).toContain('poshak:backups:delete');

    const html = renderToStaticMarkup(React.createElement(BackupsWorkspace));
    expect(html).toContain('Local Backups &amp; Safe Restore');
    expect(html).toContain('Create Backup Now');
    expect(html).toContain('Open Backup Folder');

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-backups-ipc-'));
    tempDirs.push(root);
    const appPaths = resolveAppPaths(root);
    ensureAppDirectories(appPaths);

    await initDatabase({
      dbFile: appPaths.dbFile,
      migrationsDir: MIGRATIONS_DIR,
      backupsDir: appPaths.backupsDir,
      appVersion: '0.1.0',
    });

    const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
    const sessionStore = createSessionStore();
    const { register } = createIpcRegistrar({
      ipcMain: {
        handle: (channel: string, fn: (...args: unknown[]) => Promise<unknown>) => {
          handlers.set(channel, fn);
        },
      },
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      isPackaged: false,
      devServerUrl: 'http://localhost:5173',
      prodEntryUrl: 'file:///dist/index.html',
      sessionStore,
    });

    registerBackupsIpc({
      registerIpc: register,
      app: { getVersion: () => '0.1.0' },
      appPaths,
      migrationsDir: MIGRATIONS_DIR,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      sessionStore,
    });

    const mockEvent = {
      sender: { id: 1 },
      senderFrame: { url: 'http://localhost:5173/', routingId: 10, parent: null },
    };

    // Unauthenticated rejected
    const listHandler = handlers.get('poshak:backups:list')!;
    const unauth = (await listHandler(mockEvent)) as { ok: boolean; error?: { code: string } };
    expect(unauth.ok).toBe(false);
    expect(unauth.error?.code).toBe('UNAUTHORIZED');

    // Authenticated succeeds
    sessionStore.startSession({
      accountId: 'u1',
      email: 'owner@poshak.pk',
      event: mockEvent,
    });
    const authedList = (await listHandler(mockEvent)) as { ok: boolean; data?: { items: unknown[] } };
    expect(authedList.ok).toBe(true);
    expect(Array.isArray(authedList.data?.items)).toBe(true);

    // Strict Zod rejects unknown keys
    const verifyHandler = handlers.get('poshak:backups:verify')!;
    const badZod = (await verifyHandler(mockEvent, { name: 'abc', extra: true })) as { ok: boolean };
    expect(badZod.ok).toBe(false);

    // Session invalidation blocks subsequent calls
    sessionStore.invalidateSession();
    const afterLogout = (await listHandler(mockEvent)) as { ok: boolean; error?: { code: string } };
    expect(afterLogout.ok).toBe(false);
    expect(afterLogout.error?.code).toBe('UNAUTHORIZED');
  });
});
