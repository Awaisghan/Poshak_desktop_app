const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { AppError } = require('../utils/errors.cjs');
const { resolveSafeChildPath } = require('../utils/paths.cjs');

const RESTORE_JOURNAL_FILENAME = 'restore-journal.json';

function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  const data = fs.readFileSync(filePath);
  hash.update(data);
  return hash.digest('hex');
}

/**
 * Opens a SQLite file in read-only mode and runs PRAGMA integrity_check.
 *
 * @param {string} filePath
 * @returns {boolean}
 */
function verifyDatabaseFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return false;
  }

  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size === 0) {
    return false;
  }

  let db = null;
  try {
    db = new Database(filePath, { readonly: true, fileMustExist: true });
    const result = db.pragma('integrity_check', { simple: true });
    return result === 'ok';
  } catch {
    return false;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close error
      }
    }
  }
}

/**
 * Removes lingering WAL/SHM sidecar files before replacing the main SQLite file.
 *
 * @param {string} dbFile
 */
function removeWalSidecars(dbFile) {
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${dbFile}${suffix}`;
    if (fs.existsSync(sidecar)) {
      fs.unlinkSync(sidecar);
    }
  }
}

/**
 * Creates an online backup from an active better-sqlite3 connection and verifies
 * integrity before atomically moving it to destPath.
 *
 * @param {import('better-sqlite3').Database} sqliteDb
 * @param {string} destPath
 * @returns {Promise<string>}
 */
async function createVerifiedBackup(sqliteDb, destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tempPath = `${destPath}.tmp-${Date.now()}`;

  try {
    await sqliteDb.backup(tempPath);

    let checkDb = null;
    try {
      checkDb = new Database(tempPath);
      checkDb.pragma('wal_checkpoint(TRUNCATE)');
      checkDb.pragma('journal_mode = DELETE');
      const result = checkDb.pragma('integrity_check', { simple: true });
      if (result !== 'ok') {
        throw new AppError('BACKUP_INVALID', 'Backup integrity verification failed.');
      }
    } finally {
      if (checkDb) {
        try {
          checkDb.close();
        } catch {
          // ignore close error
        }
      }
    }

    removeWalSidecars(tempPath);
    fs.renameSync(tempPath, destPath);
    return destPath;
  } catch (error) {
    if (fs.existsSync(tempPath)) {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // ignore cleanup failure
      }
    }
    throw error;
  }
}

/**
 * Safely restores a verified single-file SQLite backup over dbFile.
 *
 * @param {{
 *   backupPath: string,
 *   dbFile: string,
 *   closeConnections: () => Promise<void>,
 *   reopenConnections: () => Promise<void>,
 * }} opts
 * @returns {Promise<{ safetySnapshotPath: string | null }>}
 */
async function restoreVerifiedBackup(opts) {
  const { backupPath, dbFile, closeConnections, reopenConnections } = opts;

  if (!verifyDatabaseFile(backupPath)) {
    throw new AppError(
      'BACKUP_INVALID',
      'Selected backup file failed integrity verification and cannot be restored.',
    );
  }

  await closeConnections();

  let safetySnapshotPath = null;
  if (verifyDatabaseFile(dbFile)) {
    safetySnapshotPath = `${dbFile}.pre-restore-${Date.now()}.bak`;
    fs.copyFileSync(dbFile, safetySnapshotPath);
  }

  try {
    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    removeWalSidecars(dbFile);

    const stagedPath = `${dbFile}.restore-tmp-${Date.now()}`;
    fs.copyFileSync(backupPath, stagedPath);

    if (!verifyDatabaseFile(stagedPath)) {
      fs.unlinkSync(stagedPath);
      throw new AppError('BACKUP_INVALID', 'Staged restore file failed integrity verification.');
    }

    fs.renameSync(stagedPath, dbFile);
  } catch (error) {
    if (safetySnapshotPath && fs.existsSync(safetySnapshotPath) && !verifyDatabaseFile(dbFile)) {
      try {
        removeWalSidecars(dbFile);
        fs.copyFileSync(safetySnapshotPath, dbFile);
      } catch {
        // preserve original error
      }
    }
    throw error;
  }

  await reopenConnections();
  return { safetySnapshotPath };
}

/**
 * Windows-compatible directory replacement: clears targetDir and copies
 * all files from sourceDir into targetDir safely without relying on POSIX
 * rename-over-directory semantics.
 *
 * @param {string} sourceDir
 * @param {string} targetDir
 */
function replaceDirectoryContents(sourceDir, targetDir) {
  const parent = path.dirname(targetDir);
  fs.mkdirSync(parent, { recursive: true });

  if (fs.existsSync(targetDir)) {
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
  fs.mkdirSync(targetDir, { recursive: true });

  if (!fs.existsSync(sourceDir)) {
    return;
  }

  const entries = fs.readdirSync(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const src = resolveSafeChildPath(sourceDir, entry.name);
    const dst = resolveSafeChildPath(targetDir, entry.name);
    fs.copyFileSync(src, dst);
  }
}

/**
 * Creates an atomic workspace bundle backup containing poshak.db, images/, and
 * manifest.json with SHA-256 checksums for every file.
 *
 * @param {{
 *   sqliteDb: import('better-sqlite3').Database,
 *   imagesDir: string,
 *   destBundleDir: string,
 *   appVersion: string,
 * }} opts
 */
async function createWorkspaceBackup(opts) {
  const { sqliteDb, imagesDir, destBundleDir, appVersion } = opts;
  const parentDir = path.dirname(destBundleDir);
  fs.mkdirSync(parentDir, { recursive: true });

  const tempBundleDir = `${destBundleDir}.tmp-${Date.now()}`;
  const tempDbPath = path.join(tempBundleDir, 'poshak.db');
  const tempImagesDir = path.join(tempBundleDir, 'images');

  try {
    fs.mkdirSync(tempImagesDir, { recursive: true });
    await createVerifiedBackup(sqliteDb, tempDbPath);

    const imageChecksums = {};
    if (fs.existsSync(imagesDir)) {
      const entries = fs.readdirSync(imagesDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || entry.name.includes('.tmp-')) continue;
        const srcPath = resolveSafeChildPath(imagesDir, entry.name);
        const dstPath = resolveSafeChildPath(tempImagesDir, entry.name);
        fs.copyFileSync(srcPath, dstPath);
        imageChecksums[entry.name] = computeFileSha256(dstPath);
      }
    }

    const manifest = {
      formatVersion: 1,
      appVersion,
      createdAt: new Date().toISOString(),
      dbSha256: computeFileSha256(tempDbPath),
      images: imageChecksums,
    };

    fs.writeFileSync(
      path.join(tempBundleDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2),
      'utf8',
    );

    // Verify staged bundle before atomic rename
    verifyWorkspaceBundle(tempBundleDir);

    if (fs.existsSync(destBundleDir)) {
      fs.rmSync(destBundleDir, { recursive: true, force: true });
    }
    fs.renameSync(tempBundleDir, destBundleDir);

    return { bundleDir: destBundleDir, manifest };
  } catch (error) {
    if (fs.existsSync(tempBundleDir)) {
      try {
        fs.rmSync(tempBundleDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup failure
      }
    }
    throw error;
  }
}

function hasDuplicateImagesKeysInRawJson(rawJson) {
  const imagesPropMatch = /"images"\s*:\s*\{([\s\S]*?)\}/.exec(rawJson);
  if (!imagesPropMatch) return false;
  const body = imagesPropMatch[1];
  const keyRegex = /"((?:[^"\\]|\\.)*)"\s*:/g;
  const seen = new Set();
  let match;
  while ((match = keyRegex.exec(body)) !== null) {
    const key = match[1];
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

function isValidImageBasename(filename) {
  return (
    typeof filename === 'string' &&
    filename.length > 0 &&
    filename !== '.' &&
    filename !== '..' &&
    !filename.includes('/') &&
    !filename.includes('\\') &&
    path.basename(filename) === filename
  );
}

/**
 * Verifies a workspace backup bundle's manifest, DB integrity, and image checksums.
 * Rejects symlinks, unlisted files, path traversal, and duplicate/malformed entries.
 *
 * @param {string} bundleDir
 */
function verifyWorkspaceBundle(bundleDir) {
  const manifestPath = path.join(bundleDir, 'manifest.json');
  const bundleDbPath = path.join(bundleDir, 'poshak.db');
  const bundleImagesDir = path.join(bundleDir, 'images');

  if (!fs.existsSync(manifestPath) || !fs.existsSync(bundleDbPath)) {
    throw new AppError('BACKUP_INVALID', 'Workspace backup bundle is incomplete.');
  }

  let rawManifest;
  let manifest;
  try {
    rawManifest = fs.readFileSync(manifestPath, 'utf8');
    manifest = JSON.parse(rawManifest);
  } catch {
    throw new AppError('BACKUP_INVALID', 'Workspace backup manifest is unreadable.');
  }

  if (
    !manifest ||
    typeof manifest !== 'object' ||
    Array.isArray(manifest) ||
    manifest.formatVersion !== 1 ||
    typeof manifest.dbSha256 !== 'string' ||
    !manifest.images ||
    typeof manifest.images !== 'object' ||
    Array.isArray(manifest.images)
  ) {
    throw new AppError('BACKUP_INVALID', 'Workspace backup manifest format is unsupported.');
  }

  if (hasDuplicateImagesKeysInRawJson(rawManifest)) {
    throw new AppError('BACKUP_INVALID', 'Workspace backup manifest contains duplicate image keys.');
  }

  if (!verifyDatabaseFile(bundleDbPath)) {
    throw new AppError('BACKUP_INVALID', 'Backup database failed SQLite integrity check.');
  }

  if (computeFileSha256(bundleDbPath) !== manifest.dbSha256) {
    throw new AppError('BACKUP_INVALID', 'Backup database checksum mismatch.');
  }

  const images = manifest.images;
  const manifestKeys = Object.keys(images);
  const seenLower = new Set();

  for (const filename of manifestKeys) {
    if (!isValidImageBasename(filename)) {
      throw new AppError('BACKUP_INVALID', `Invalid image filename in manifest: ${filename}`);
    }
    const lower = filename.toLowerCase();
    if (seenLower.has(lower)) {
      throw new AppError('BACKUP_INVALID', `Duplicate image filename in manifest: ${filename}`);
    }
    seenLower.add(lower);
  }

  const actualFiles = new Set();
  if (fs.existsSync(bundleImagesDir)) {
    const dirStat = fs.lstatSync(bundleImagesDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new AppError('BACKUP_INVALID', 'Backup images path is not a regular directory.');
    }

    const entries = fs.readdirSync(bundleImagesDir);
    for (const entryName of entries) {
      const fullPath = resolveSafeChildPath(bundleImagesDir, entryName);
      const stat = fs.lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        throw new AppError('BACKUP_INVALID', `Symbolic link not permitted in backup images: ${entryName}`);
      }
      if (!stat.isFile()) {
        throw new AppError('BACKUP_INVALID', `Unexpected non-file entry in backup images: ${entryName}`);
      }
      if (!Object.prototype.hasOwnProperty.call(images, entryName)) {
        throw new AppError('BACKUP_INVALID', `Unexpected unlisted file in backup images: ${entryName}`);
      }
      actualFiles.add(entryName);
    }
  }

  for (const [filename, expectedSha] of Object.entries(images)) {
    const imgPath = resolveSafeChildPath(bundleImagesDir, filename);
    if (!actualFiles.has(filename) || !fs.existsSync(imgPath)) {
      throw new AppError('BACKUP_INVALID', `Missing image in backup bundle: ${filename}`);
    }
    if (typeof expectedSha !== 'string' || computeFileSha256(imgPath) !== expectedSha) {
      throw new AppError('BACKUP_INVALID', `Corrupted image in backup bundle: ${filename}`);
    }
  }

  if (actualFiles.size !== manifestKeys.length) {
    throw new AppError('BACKUP_INVALID', 'Backup image set does not match manifest.');
  }

  return manifest;
}

function writeRestoreJournal(journalPath, payload) {
  const parentDir = path.dirname(journalPath);
  fs.mkdirSync(parentDir, { recursive: true });
  const tempPath = `${journalPath}.tmp-${Date.now()}`;

  const fd = fs.openSync(tempPath, 'w');
  try {
    fs.writeFileSync(fd, JSON.stringify(payload, null, 2), 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  fs.renameSync(tempPath, journalPath);

  // Best-effort directory flush where supported by the OS/filesystem
  try {
    const dirFd = fs.openSync(parentDir, 'r');
    try {
      fs.fsyncSync(dirFd);
    } finally {
      fs.closeSync(dirFd);
    }
  } catch {
    // Directory fsync is not supported on all platforms/filesystems (e.g. Windows)
  }
}

/**
 * Checks for an interrupted workspace restore on startup and rolls back both
 * poshak.db and images/ from verified safety snapshots before DB initialization.
 *
 * @param {{
 *   dataDir: string,
 *   dbFile: string,
 *   imagesDir: string,
 *   logger?: { info: Function, warn: Function, error: Function },
 * }} opts
 * @returns {{ recovered: boolean }}
 */
function recoverInterruptedRestore(opts) {
  const { dataDir, dbFile, imagesDir, logger } = opts;
  const journalPath = path.join(dataDir, RESTORE_JOURNAL_FILENAME);

  if (!fs.existsSync(journalPath)) {
    return { recovered: false };
  }

  let journal;
  try {
    journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
  } catch {
    throw new AppError(
      'INCOMPLETE_RESTORE_UNRECOVERABLE',
      'Restore recovery journal is corrupted. Manual intervention is required.',
    );
  }

  const { safetyDbPath, safetyImagesDir, stage } = journal;
  if (!safetyDbPath || !verifyDatabaseFile(safetyDbPath)) {
    throw new AppError(
      'INCOMPLETE_RESTORE_UNRECOVERABLE',
      `Incomplete restore detected at stage "${stage}", and safety database snapshot is missing or invalid.`,
    );
  }

  if (!safetyImagesDir || !fs.existsSync(safetyImagesDir)) {
    throw new AppError(
      'INCOMPLETE_RESTORE_UNRECOVERABLE',
      `Incomplete restore detected at stage "${stage}", and safety images snapshot is missing.`,
    );
  }

  removeWalSidecars(dbFile);
  const stagedDb = `${dbFile}.recover-tmp-${Date.now()}`;
  fs.copyFileSync(safetyDbPath, stagedDb);
  if (!verifyDatabaseFile(stagedDb)) {
    fs.unlinkSync(stagedDb);
    throw new AppError(
      'INCOMPLETE_RESTORE_UNRECOVERABLE',
      'Recovered database snapshot failed integrity verification.',
    );
  }
  fs.renameSync(stagedDb, dbFile);

  replaceDirectoryContents(safetyImagesDir, imagesDir);
  fs.unlinkSync(journalPath);

  logger?.warn('db:backup', 'Rolled back interrupted workspace restore from safety snapshots', {
    interruptedStage: stage,
  });

  return { recovered: true };
}

/**
 * Restores a verified workspace bundle (poshak.db + images/) using a persistent
 * recovery journal so an interrupted restore can never leave DB and images mismatched.
 *
 * @param {{
 *   bundleDir: string,
 *   dataDir: string,
 *   dbFile: string,
 *   imagesDir: string,
 *   closeConnections: () => Promise<void>,
 *   reopenConnections: () => Promise<void>,
 *   onBeforeStage?: (stage: string) => void,
 * }} opts
 */
async function restoreWorkspaceBackup(opts) {
  const {
    bundleDir,
    dataDir,
    dbFile,
    imagesDir,
    closeConnections,
    reopenConnections,
    onBeforeStage,
  } = opts;

  verifyWorkspaceBundle(bundleDir);
  await closeConnections();

  const stamp = Date.now();
  const safetyRoot = path.join(dataDir, `restore-safety-${stamp}`);
  const safetyDbPath = path.join(safetyRoot, 'poshak.db');
  const safetyImagesDir = path.join(safetyRoot, 'images');
  const journalPath = path.join(dataDir, RESTORE_JOURNAL_FILENAME);

  fs.mkdirSync(safetyImagesDir, { recursive: true });

  if (!verifyDatabaseFile(dbFile)) {
    throw new AppError(
      'DB_CORRUPTED',
      'Current database failed integrity check before workspace restore.',
    );
  }
  fs.copyFileSync(dbFile, safetyDbPath);
  replaceDirectoryContents(imagesDir, safetyImagesDir);

  const journalBase = {
    startedAt: new Date().toISOString(),
    bundleDir,
    safetyDbPath,
    safetyImagesDir,
  };

  try {
    onBeforeStage?.('REPLACING_DB');
    writeRestoreJournal(journalPath, { ...journalBase, stage: 'REPLACING_DB' });

    removeWalSidecars(dbFile);
    const stagedDb = `${dbFile}.restore-tmp-${stamp}`;
    fs.copyFileSync(path.join(bundleDir, 'poshak.db'), stagedDb);
    if (!verifyDatabaseFile(stagedDb)) {
      fs.unlinkSync(stagedDb);
      throw new AppError('BACKUP_INVALID', 'Restored database failed integrity check.');
    }
    fs.renameSync(stagedDb, dbFile);

    onBeforeStage?.('REPLACING_IMAGES');
    writeRestoreJournal(journalPath, { ...journalBase, stage: 'REPLACING_IMAGES' });
    replaceDirectoryContents(path.join(bundleDir, 'images'), imagesDir);

    onBeforeStage?.('VERIFYING');
    writeRestoreJournal(journalPath, { ...journalBase, stage: 'VERIFYING' });
    if (!verifyDatabaseFile(dbFile)) {
      throw new AppError('BACKUP_INVALID', 'Final database verification failed.');
    }

    fs.unlinkSync(journalPath);
    fs.rmSync(safetyRoot, { recursive: true, force: true });
  } catch (error) {
    // Attempt immediate rollback from safety snapshots; if rollback itself is interrupted,
    // restore-journal.json remains on disk for startup recovery.
    try {
      recoverInterruptedRestore({ dataDir, dbFile, imagesDir });
      fs.rmSync(safetyRoot, { recursive: true, force: true });
    } catch {
      // Leave journal + safetyRoot intact so startup recovery handles it
    }
    throw error;
  }

  await reopenConnections();
  return { restored: true };
}

module.exports = {
  RESTORE_JOURNAL_FILENAME,
  verifyDatabaseFile,
  createVerifiedBackup,
  restoreVerifiedBackup,
  removeWalSidecars,
  createWorkspaceBackup,
  verifyWorkspaceBundle,
  recoverInterruptedRestore,
  restoreWorkspaceBackup,
  replaceDirectoryContents,
};
