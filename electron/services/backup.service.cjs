const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { AppError } = require('../utils/errors.cjs');
const { resolveSafeChildPath } = require('../utils/paths.cjs');
const {
  createWorkspaceBackup,
  verifyWorkspaceBundle,
  verifyDatabaseFile,
  restoreWorkspaceBackup,
  restoreVerifiedBackup,
  replaceDirectoryContents,
} = require('../db/backup.cjs');
const { recordAudit } = require('./audit.service.cjs');

function assertSafeBackupName(name) {
  if (
    typeof name !== 'string' ||
    name.trim().length === 0 ||
    name.includes('/') ||
    name.includes('\\') ||
    name === '.' ||
    name === '..' ||
    path.basename(name) !== name
  ) {
    throw new AppError('VALIDATION_ERROR', 'Invalid backup name.');
  }
  return name.trim();
}

function getDirectorySizeBytes(dirPath) {
  let total = 0;
  if (!fs.existsSync(dirPath)) return 0;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += getDirectorySizeBytes(full);
    } else if (entry.isFile()) {
      try {
        total += fs.statSync(full).size;
      } catch {
        // ignore transient file stat error
      }
    }
  }
  return total;
}

function formatBackupStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
    '-',
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
    pad(date.getUTCSeconds()),
  ].join('');
}

function inspectBackupEntry(backupsDir, entryName) {
  const fullPath = resolveSafeChildPath(backupsDir, entryName);
  let stat;
  try {
    stat = fs.lstatSync(fullPath);
  } catch {
    return null;
  }
  if (stat.isSymbolicLink()) return null;

  if (stat.isDirectory()) {
    if (entryName.includes('.tmp-')) return null;
    const manifestPath = path.join(fullPath, 'manifest.json');
    const dbPath = path.join(fullPath, 'poshak.db');
    if (!fs.existsSync(manifestPath) || !fs.existsSync(dbPath)) {
      return null;
    }

    let manifest = null;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
      manifest = null;
    }

    const imageCount =
      manifest && manifest.images && typeof manifest.images === 'object'
        ? Object.keys(manifest.images).length
        : 0;

    return {
      name: entryName,
      kind: 'WORKSPACE_BUNDLE',
      createdAt:
        typeof manifest?.createdAt === 'string'
          ? manifest.createdAt
          : stat.mtime.toISOString(),
      sizeBytes: getDirectorySizeBytes(fullPath),
      appVersion: typeof manifest?.appVersion === 'string' ? manifest.appVersion : null,
      imageCount,
      dbSha256: typeof manifest?.dbSha256 === 'string' ? manifest.dbSha256 : null,
    };
  }

  if (stat.isFile() && entryName.endsWith('.db') && !entryName.includes('.tmp-')) {
    return {
      name: entryName,
      kind: 'SQLITE_FILE',
      createdAt: stat.mtime.toISOString(),
      sizeBytes: stat.size,
      appVersion: null,
      imageCount: 0,
      dbSha256: null,
    };
  }

  return null;
}

/**
 * Lists all recognized local backups (workspace bundles & single SQLite snapshots)
 * sorted newest first.
 */
function listBackups({ backupsDir, dbFile }) {
  fs.mkdirSync(backupsDir, { recursive: true });
  const entries = fs.readdirSync(backupsDir);
  const items = [];

  for (const entryName of entries) {
    const item = inspectBackupEntry(backupsDir, entryName);
    if (item) items.push(item);
  }

  items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  let currentDbSizeBytes = 0;
  if (dbFile && fs.existsSync(dbFile)) {
    try {
      currentDbSizeBytes = fs.statSync(dbFile).size;
    } catch {
      currentDbSizeBytes = 0;
    }
  }

  return {
    backupsDir,
    currentDbSizeBytes,
    items,
  };
}

/**
 * Creates a verified full workspace backup bundle (poshak.db + images/ + SHA-256 manifest.json).
 */
async function createLocalBackup({ sqliteDb, prisma, appPaths, appVersion, actorId, note }) {
  fs.mkdirSync(appPaths.backupsDir, { recursive: true });

  const stamp = formatBackupStamp(new Date());
  let backupName = `poshak-backup-${stamp}`;
  let destBundleDir = resolveSafeChildPath(appPaths.backupsDir, backupName);
  let suffix = 1;
  while (fs.existsSync(destBundleDir)) {
    backupName = `poshak-backup-${stamp}-${suffix}`;
    destBundleDir = resolveSafeChildPath(appPaths.backupsDir, backupName);
    suffix += 1;
  }

  await createWorkspaceBackup({
    sqliteDb,
    imagesDir: appPaths.imagesDir,
    destBundleDir,
    appVersion,
  });

  const item = inspectBackupEntry(appPaths.backupsDir, backupName);

  if (prisma) {
    await recordAudit(prisma, {
      actorId: actorId ?? null,
      action: 'BACKUP_CREATED',
      entityType: 'BACKUP',
      entityId: backupName,
      metadata: {
        kind: 'WORKSPACE_BUNDLE',
        sizeBytes: item?.sizeBytes ?? 0,
        imageCount: item?.imageCount ?? 0,
        note: note ? String(note).trim().slice(0, 120) : undefined,
      },
    });
  }

  return item;
}

/**
 * Runs full integrity & SHA-256 checksum verification on a named backup in backupsDir.
 */
function verifyLocalBackup({ backupsDir, backupName }) {
  const safeName = assertSafeBackupName(backupName);
  const targetPath = resolveSafeChildPath(backupsDir, safeName);

  if (!fs.existsSync(targetPath)) {
    throw new AppError('NOT_FOUND', 'Selected backup does not exist.');
  }

  const stat = fs.lstatSync(targetPath);
  if (stat.isSymbolicLink()) {
    throw new AppError('BACKUP_INVALID', 'Symbolic links are not valid backups.');
  }

  const verifiedAt = new Date().toISOString();

  if (stat.isDirectory()) {
    try {
      const manifest = verifyWorkspaceBundle(targetPath);
      return {
        name: safeName,
        kind: 'WORKSPACE_BUNDLE',
        valid: true,
        message: 'Workspace backup passed SQLite integrity check and all SHA-256 checksums.',
        verifiedAt,
        imageCount: Object.keys(manifest.images ?? {}).length,
        dbSha256: manifest.dbSha256,
      };
    } catch (err) {
      return {
        name: safeName,
        kind: 'WORKSPACE_BUNDLE',
        valid: false,
        message: err instanceof Error ? err.message : 'Workspace backup verification failed.',
        verifiedAt,
      };
    }
  }

  const ok = verifyDatabaseFile(targetPath);
  return {
    name: safeName,
    kind: 'SQLITE_FILE',
    valid: ok,
    message: ok
      ? 'SQLite snapshot passed PRAGMA integrity_check.'
      : 'SQLite snapshot failed PRAGMA integrity_check.',
    verifiedAt,
  };
}

/**
 * Exports a verified backup to a user-chosen destination folder (e.g., USB drive).
 */
async function exportLocalBackup({ backupsDir, backupName, destDir, prisma, actorId }) {
  const safeName = assertSafeBackupName(backupName);
  const verification = verifyLocalBackup({ backupsDir, backupName: safeName });
  if (!verification.valid) {
    throw new AppError('BACKUP_INVALID', `Cannot export corrupted backup: ${verification.message}`);
  }

  if (!destDir || typeof destDir !== 'string' || !fs.existsSync(destDir)) {
    throw new AppError('VALIDATION_ERROR', 'Destination folder does not exist.');
  }

  const sourcePath = resolveSafeChildPath(backupsDir, safeName);
  const exportedPath = resolveSafeChildPath(destDir, safeName);

  if (path.resolve(sourcePath) === path.resolve(exportedPath)) {
    throw new AppError('VALIDATION_ERROR', 'Destination folder must be different from the local backups folder.');
  }

  if (verification.kind === 'WORKSPACE_BUNDLE') {
    fs.mkdirSync(exportedPath, { recursive: true });
    fs.copyFileSync(path.join(sourcePath, 'poshak.db'), path.join(exportedPath, 'poshak.db'));
    fs.copyFileSync(path.join(sourcePath, 'manifest.json'), path.join(exportedPath, 'manifest.json'));
    replaceDirectoryContents(path.join(sourcePath, 'images'), path.join(exportedPath, 'images'));
    verifyWorkspaceBundle(exportedPath);
  } else {
    fs.copyFileSync(sourcePath, exportedPath);
    if (!verifyDatabaseFile(exportedPath)) {
      fs.unlinkSync(exportedPath);
      throw new AppError('BACKUP_INVALID', 'Exported SQLite file failed verification.');
    }
  }

  if (prisma) {
    await recordAudit(prisma, {
      actorId: actorId ?? null,
      action: 'BACKUP_EXPORTED',
      entityType: 'BACKUP',
      entityId: safeName,
      metadata: {
        kind: verification.kind,
        exportedPath,
      },
    });
  }

  return {
    name: safeName,
    kind: verification.kind,
    exportedPath,
  };
}

/**
 * Safely restores a verified local backup after confirming the owner's current password.
 * Creates an automatic pre-restore safety snapshot before modifying any active files.
 */
async function restoreLocalBackup({
  backupsDir,
  backupName,
  password,
  actorId,
  prisma,
  appPaths,
  migrationsDir,
  appVersion,
  logger,
  closeConnections,
  reopenConnections,
}) {
  const safeName = assertSafeBackupName(backupName);
  if (typeof password !== 'string' || password.length === 0) {
    throw new AppError('VALIDATION_ERROR', 'Owner password is required to restore a backup.');
  }

  const owner = actorId
    ? await prisma.ownerAccount.findUnique({ where: { id: actorId } })
    : await prisma.ownerAccount.findFirst();

  if (!owner) {
    throw new AppError('UNAUTHORIZED', 'Owner account is required to restore a backup.');
  }

  const passwordValid = await bcrypt.compare(password, owner.passwordHash);
  if (!passwordValid) {
    throw new AppError('INVALID_CREDENTIALS', 'Incorrect owner password. Restore aborted.');
  }

  const verification = verifyLocalBackup({ backupsDir, backupName: safeName });
  if (!verification.valid) {
    throw new AppError('BACKUP_INVALID', `Cannot restore corrupted backup: ${verification.message}`);
  }

  const targetPath = resolveSafeChildPath(backupsDir, safeName);

  const reopen = async () => {
    await reopenConnections({
      dbFile: appPaths.dbFile,
      migrationsDir,
      backupsDir: appPaths.backupsDir,
      appVersion,
      logger,
    });
  };

  if (verification.kind === 'WORKSPACE_BUNDLE') {
    await restoreWorkspaceBackup({
      bundleDir: targetPath,
      dataDir: appPaths.dataDir,
      dbFile: appPaths.dbFile,
      imagesDir: appPaths.imagesDir,
      closeConnections,
      reopenConnections: reopen,
    });
  } else {
    await restoreVerifiedBackup({
      backupPath: targetPath,
      dbFile: appPaths.dbFile,
      closeConnections,
      reopenConnections: reopen,
    });
  }

  return {
    restored: true,
    name: safeName,
    kind: verification.kind,
    requiresRelogin: true,
  };
}

/**
 * Deletes a single named backup from backupsDir.
 */
async function deleteLocalBackup({ backupsDir, backupName, prisma, actorId }) {
  const safeName = assertSafeBackupName(backupName);
  const targetPath = resolveSafeChildPath(backupsDir, safeName);

  if (!fs.existsSync(targetPath)) {
    throw new AppError('NOT_FOUND', 'Backup not found.');
  }

  const stat = fs.lstatSync(targetPath);
  if (stat.isSymbolicLink()) {
    throw new AppError('BACKUP_INVALID', 'Refusing to delete symbolic link.');
  }

  if (stat.isDirectory()) {
    fs.rmSync(targetPath, { recursive: true, force: true });
  } else {
    fs.unlinkSync(targetPath);
  }

  if (prisma) {
    await recordAudit(prisma, {
      actorId: actorId ?? null,
      action: 'BACKUP_DELETED',
      entityType: 'BACKUP',
      entityId: safeName,
      metadata: {},
    });
  }

  return { deleted: true, name: safeName };
}

module.exports = {
  listBackups,
  createLocalBackup,
  verifyLocalBackup,
  exportLocalBackup,
  restoreLocalBackup,
  deleteLocalBackup,
};
