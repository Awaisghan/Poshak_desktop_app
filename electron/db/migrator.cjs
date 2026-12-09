const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { AppError } = require('../utils/errors.cjs');
const { createVerifiedBackup, removeWalSidecars, verifyDatabaseFile } = require('./backup.cjs');

const PRISMA_MIGRATIONS_DDL = `
CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
    "id"                    TEXT PRIMARY KEY NOT NULL,
    "checksum"              TEXT NOT NULL,
    "finished_at"           DATETIME,
    "migration_name"        TEXT NOT NULL,
    "logs"                  TEXT,
    "rolled_back_at"        DATETIME,
    "started_at"            DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "applied_steps_count"   INTEGER NOT NULL DEFAULT 0
);
`;

/**
 * Computes SHA-256 hex checksum matching Prisma Migrate's migration.sql checksum.
 *
 * @param {string} sqlContent
 * @returns {string}
 */
function computeMigrationChecksum(sqlContent) {
  return crypto.createHash('sha256').update(sqlContent).digest('hex');
}

/**
 * Reads sorted migration directories containing migration.sql.
 *
 * @param {string} migrationsDir
 * @returns {Array<{ name: string, sqlPath: string, sql: string, checksum: string }>}
 */
function loadMigrations(migrationsDir) {
  if (!fs.existsSync(migrationsDir)) {
    throw new AppError('MIGRATIONS_MISSING', `Migrations directory not found: ${migrationsDir}`);
  }

  const entries = fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  const migrations = [];
  for (const name of entries) {
    const sqlPath = path.join(migrationsDir, name, 'migration.sql');
    if (!fs.existsSync(sqlPath)) continue;
    const sql = fs.readFileSync(sqlPath, 'utf8');
    migrations.push({
      name,
      sqlPath,
      sql,
      checksum: computeMigrationChecksum(sql),
    });
  }

  return migrations;
}

/**
 * Runs pending Prisma-compatible SQL migrations with automatic pre-migration
 * online backup, integrity checks, and rollback/recovery on failure.
 *
 * @param {{
 *   dbFile: string,
 *   migrationsDir: string,
 *   backupsDir: string,
 *   appVersion: string,
 *   logger?: { info: Function, warn: Function, error: Function },
 * }} opts
 * @returns {Promise<{ applied: string[], backupPath: string | null }>}
 */
async function runMigrations(opts) {
  const { dbFile, migrationsDir, backupsDir, appVersion, logger } = opts;
  const migrations = loadMigrations(migrationsDir);

  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const dbExisted = fs.existsSync(dbFile) && fs.statSync(dbFile).size > 0;

  if (dbExisted && !verifyDatabaseFile(dbFile)) {
    throw new AppError(
      'DB_CORRUPTED',
      'Database integrity check failed. Please restore a verified backup from the backups folder.',
    );
  }

  let db = new Database(dbFile);
  let backupPath = null;

  try {
    db.pragma('busy_timeout = 5000');
    db.pragma('foreign_keys = ON');
    db.exec(PRISMA_MIGRATIONS_DDL);

    const existingRows = db
      .prepare(
        `SELECT id, checksum, finished_at, migration_name, rolled_back_at
         FROM "_prisma_migrations"
         ORDER BY started_at ASC`,
      )
      .all();

    const incomplete = existingRows.find(
      (row) => row.finished_at === null && row.rolled_back_at === null,
    );
    if (incomplete) {
      throw new AppError(
        'INCOMPLETE_MIGRATION',
        `Detected incomplete migration "${incomplete.migration_name}". Restore a pre-migration backup before continuing.`,
      );
    }

    const appliedByName = new Map();
    for (const row of existingRows) {
      if (row.finished_at !== null && row.rolled_back_at === null) {
        appliedByName.set(row.migration_name, row);
      }
    }

    // Verify checksums of already-applied migrations; halt on mismatch
    for (const migration of migrations) {
      const applied = appliedByName.get(migration.name);
      if (applied && applied.checksum !== migration.checksum) {
        logger?.error('db:migrator', 'Migration checksum mismatch detected', {
          migration: migration.name,
        });
        throw new AppError(
          'MIGRATION_CHECKSUM_MISMATCH',
          `Applied migration "${migration.name}" checksum does not match migration.sql.`,
        );
      }
    }

    const pending = migrations.filter((m) => !appliedByName.has(m.name));
    if (pending.length === 0) {
      return { applied: [], backupPath: null };
    }

    // Create verified pre-migration online backup if existing data is present
    if (dbExisted && existingRows.length > 0) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const targetBackup = path.join(
        backupsDir,
        `pre-migration-v${appVersion}-${stamp}.db`,
      );
      backupPath = await createVerifiedBackup(db, targetBackup);
      logger?.info('db:migrator', 'Created pre-migration online backup', { backupPath });
    }

    const insertStmt = db.prepare(
      `INSERT INTO "_prisma_migrations"
        ("id", "checksum", "finished_at", "migration_name", "logs", "rolled_back_at", "started_at", "applied_steps_count")
       VALUES (?, ?, ?, ?, NULL, NULL, ?, 1)`,
    );

    const appliedNames = [];

    for (const migration of pending) {
      const startedAt = Date.now();
      const disablesForeignKeys = /PRAGMA\s+foreign_keys\s*=\s*OFF\b/i.test(migration.sql);
      try {
        if (disablesForeignKeys) {
          db.pragma('foreign_keys = OFF');
        }
        db.exec('BEGIN IMMEDIATE;');
        db.exec(migration.sql);
        const finishedAt = Date.now();
        insertStmt.run(
          crypto.randomUUID(),
          migration.checksum,
          finishedAt,
          migration.name,
          startedAt,
        );
        db.exec('COMMIT;');
        appliedNames.push(migration.name);
        logger?.info('db:migrator', 'Applied migration', { migration: migration.name });
      } catch (err) {
        try {
          db.exec('ROLLBACK;');
        } catch {
          // ignore if not in transaction
        }

        // Restore pre-migration backup if one was taken
        if (backupPath && verifyDatabaseFile(backupPath)) {
          db.close();
          db = null;
          removeWalSidecars(dbFile);
          fs.copyFileSync(backupPath, dbFile);
          logger?.error('db:migrator', 'Migration failed; restored pre-migration backup', {
            migration: migration.name,
            backupPath,
            error: err instanceof Error ? err.message : String(err),
          });
        }

        throw new AppError(
          'MIGRATION_FAILED',
          `Database migration "${migration.name}" failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        if (db && disablesForeignKeys) {
          try {
            db.pragma('foreign_keys = ON');
          } catch {
            // ignore if db was closed during failure recovery
          }
        }
      }
    }

    return { applied: appliedNames, backupPath };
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

module.exports = {
  runMigrations,
  computeMigrationChecksum,
  loadMigrations,
};
