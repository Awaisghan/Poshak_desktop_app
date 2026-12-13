const { dialog, shell } = require('electron');
const { z } = require('zod');
const { getDatabase, closeDatabase, initDatabase } = require('../db/client.cjs');
const {
  listBackups,
  createLocalBackup,
  verifyLocalBackup,
  exportLocalBackup,
  restoreLocalBackup,
  deleteLocalBackup,
} = require('../services/backup.service.cjs');
const { recordAudit } = require('../services/audit.service.cjs');

const createBackupSchema = z
  .object({
    note: z.string().trim().max(120).optional(),
  })
  .strict()
  .optional();

const backupNameSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
  })
  .strict();

const restoreBackupSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    password: z.string().min(1).max(128),
  })
  .strict();

function registerBackupsIpc(ctx) {
  const { registerIpc, app, appPaths, migrationsDir, logger, sessionStore } = ctx;

  registerIpc('poshak:backups:list', {}, async () => {
    return listBackups({
      backupsDir: appPaths.backupsDir,
      dbFile: appPaths.dbFile,
    });
  });

  registerIpc('poshak:backups:create', { schema: createBackupSchema }, async (input) => {
    const { sqliteDb, prisma } = getDatabase();
    const session = sessionStore.getSession();
    return createLocalBackup({
      sqliteDb,
      prisma,
      appPaths,
      appVersion: app.getVersion(),
      actorId: session?.accountId ?? null,
      note: input?.note,
    });
  });

  registerIpc('poshak:backups:verify', { schema: backupNameSchema }, async (input) => {
    return verifyLocalBackup({
      backupsDir: appPaths.backupsDir,
      backupName: input.name,
    });
  });

  registerIpc('poshak:backups:export', { schema: backupNameSchema }, async (input) => {
    const { prisma } = getDatabase();
    const session = sessionStore.getSession();

    const pick = await dialog.showOpenDialog({
      title: 'Select Destination Folder for POSHAK Backup (e.g. USB Drive)',
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: 'Export Here',
    });

    if (pick.canceled || !pick.filePaths || pick.filePaths.length === 0) {
      return {
        cancelled: true,
        name: input.name,
        exportedPath: null,
      };
    }

    const result = await exportLocalBackup({
      backupsDir: appPaths.backupsDir,
      backupName: input.name,
      destDir: pick.filePaths[0],
      prisma,
      actorId: session?.accountId ?? null,
    });

    return {
      cancelled: false,
      ...result,
    };
  });

  registerIpc('poshak:backups:open-folder', {}, async () => {
    const errMsg = await shell.openPath(appPaths.backupsDir);
    return {
      opened: errMsg === '',
      path: appPaths.backupsDir,
      error: errMsg || null,
    };
  });

  registerIpc('poshak:backups:restore', { schema: restoreBackupSchema }, async (input) => {
    const { prisma } = getDatabase();
    const session = sessionStore.getSession();

    const result = await restoreLocalBackup({
      backupsDir: appPaths.backupsDir,
      backupName: input.name,
      password: input.password,
      actorId: session?.accountId ?? null,
      prisma,
      appPaths,
      migrationsDir,
      appVersion: app.getVersion(),
      logger,
      closeConnections: closeDatabase,
      reopenConnections: initDatabase,
    });

    // Record audit in restored database (best-effort)
    try {
      const reopened = getDatabase();
      await recordAudit(reopened.prisma, {
        actorId: null,
        action: 'BACKUP_RESTORED',
        entityType: 'BACKUP',
        entityId: input.name,
        metadata: { kind: result.kind },
      });
    } catch {
      // Do not fail restore if audit write fails
    }

    // Invalidate current session so owner logs in fresh against the restored database
    sessionStore.invalidateSession();

    return result;
  });

  registerIpc('poshak:backups:delete', { schema: backupNameSchema }, async (input) => {
    const { prisma } = getDatabase();
    const session = sessionStore.getSession();
    return deleteLocalBackup({
      backupsDir: appPaths.backupsDir,
      backupName: input.name,
      prisma,
      actorId: session?.accountId ?? null,
    });
  });
}

module.exports = { registerBackupsIpc };
