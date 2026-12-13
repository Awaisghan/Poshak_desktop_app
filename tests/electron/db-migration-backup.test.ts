import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const { initDatabase, closeDatabase } = require('../../electron/db/client.cjs');
const { runMigrations } = require('../../electron/db/migrator.cjs');
const { createVerifiedBackup, restoreVerifiedBackup } = require('../../electron/db/backup.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');

describe('electron/db (initialization, migrations, triggers & backup)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  function makeWorkspace() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-db-test-'));
    tempDirs.push(root);
    return {
      root,
      dbFile: path.join(root, 'data', 'poshak.db'),
      backupsDir: path.join(root, 'backups'),
    };
  }

  it('initializes SQLite with WAL, foreign_keys=ON, and AuditLog immutability triggers', async () => {
    const { dbFile, backupsDir } = makeWorkspace();
    const { sqliteDb, prisma } = await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.1.0',
    });

    expect(sqliteDb.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(sqliteDb.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(sqliteDb.pragma('integrity_check', { simple: true })).toBe('ok');

    // Verify PRAGMA foreign_keys=ON is active on Prisma's actual adapter connection
    const prismaFk = (await prisma.$queryRawUnsafe('PRAGMA foreign_keys;')) as Array<{
      foreign_keys: bigint | number;
    }>;
    expect(Number(prismaFk[0]?.foreign_keys)).toBe(1);

    const log = await prisma.auditLog.create({
      data: {
        action: 'TEST_EVENT',
        entityType: 'System',
        entityId: null,
      },
    });

    expect(() =>
      sqliteDb.prepare('UPDATE "AuditLog" SET action = ? WHERE id = ?').run('TAMPERED', log.id),
    ).toThrow('AuditLog is immutable');

    expect(() =>
      sqliteDb.prepare('DELETE FROM "AuditLog" WHERE id = ?').run(log.id),
    ).toThrow('AuditLog is immutable');
  });

  it('proves full compatibility with Prisma CLI migrate status and migrate deploy', async () => {
    const { dbFile, backupsDir } = makeWorkspace();
    await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.1.0',
    });
    await closeDatabase();

    const env = { ...process.env, DATABASE_URL: `file:${dbFile}` };
    const statusOut = execFileSync('npx', ['prisma', 'migrate', 'status'], {
      env,
      encoding: 'utf8',
    });
    expect(statusOut).toContain('Database schema is up to date');

    const deployOut = execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
      env,
      encoding: 'utf8',
    });
    expect(deployOut).toContain('No pending migrations to apply');
  });

  it('detects and applies a second pending migration via Prisma CLI after custom migrator init', async () => {
    const { root, dbFile, backupsDir } = makeWorkspace();
    const fixtureMigrationsDir = path.join(root, 'migrations');
    fs.cpSync(PROJECT_MIGRATIONS_DIR, fixtureMigrationsDir, { recursive: true });

    await initDatabase({
      dbFile,
      migrationsDir: fixtureMigrationsDir,
      backupsDir,
      appVersion: '0.1.0',
    });
    await closeDatabase();

    // Add a second pending migration in a temporary prisma fixture
    const secondDir = path.join(fixtureMigrationsDir, '20261207010000_add_temp_note');
    fs.mkdirSync(secondDir, { recursive: true });
    fs.writeFileSync(
      path.join(secondDir, 'migration.sql'),
      'CREATE TABLE "_TempNote" ("id" TEXT NOT NULL PRIMARY KEY, "note" TEXT NOT NULL);\n',
      'utf8',
    );

    // Create temporary schema copy alongside fixture migrations so Prisma CLI uses fixtureMigrationsDir
    const tempPrismaDir = path.join(root, 'prisma-cli');
    fs.mkdirSync(tempPrismaDir, { recursive: true });
    fs.cpSync(fixtureMigrationsDir, path.join(tempPrismaDir, 'migrations'), { recursive: true });
    fs.writeFileSync(
      path.join(tempPrismaDir, 'schema.prisma'),
      `generator client {\n  provider = "prisma-client-js"\n}\ndatasource db {\n  provider = "sqlite"\n}\n`,
      'utf8',
    );
    const tempConfig = path.join(root, 'prisma.config.mjs');
    fs.writeFileSync(
      tempConfig,
      `export default {\n  schema: '${path.join(tempPrismaDir, 'schema.prisma').replace(/\\/g, '/')}',\n  migrations: { path: '${path.join(tempPrismaDir, 'migrations').replace(/\\/g, '/')}' },\n  datasource: { url: 'file:${dbFile.replace(/\\/g, '/')}' },\n};\n`,
      'utf8',
    );

    let statusBefore: string;
    try {
      statusBefore = execFileSync(
        'npx',
        ['prisma', 'migrate', 'status', '--config', tempConfig],
        { encoding: 'utf8' },
      );
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string };
      statusBefore = `${e.stdout ?? ''}${e.stderr ?? ''}`;
    }
    expect(statusBefore).toContain('20261207010000_add_temp_note');

    const deployOut = execFileSync(
      'npx',
      ['prisma', 'migrate', 'deploy', '--config', tempConfig],
      { encoding: 'utf8' },
    );
    expect(deployOut).toContain('20261207010000_add_temp_note');

    const statusAfter = execFileSync(
      'npx',
      ['prisma', 'migrate', 'status', '--config', tempConfig],
      { encoding: 'utf8' },
    );
    expect(statusAfter).toContain('Database schema is up to date');

    const checkDb = new Database(dbFile, { readonly: true });
    const rows = checkDb
      .prepare('SELECT migration_name, finished_at FROM "_prisma_migrations" ORDER BY started_at ASC')
      .all() as Array<{ migration_name: string; finished_at: string | null }>;
    checkDb.close();

    expect(rows.map((r) => r.migration_name)).toEqual([
      '20261206193515_init',
      '20261206200330_add_owner_account',
      '20261206203831_add_catalog_phase2a',
      '20261208163316_add_product_variants',
      '20261208173434_add_barcodes',
      '20261208181218_add_inventory_stock',
      '20261208185800_add_purchases_and_pos_sales',
      '20261209151000_add_sales_returns_and_exchanges',
      '20261209163000_add_customer_accounts_and_udhaar',
      '20261209235500_add_supplier_accounts_and_payables',
      '20261210004000_add_cash_management',
      '20261210010000_add_shop_expenses',
      '20261207010000_add_temp_note',
    ]);
    expect(rows.every((r) => r.finished_at !== null)).toBe(true);
  });

  it('halts on applied migration checksum mismatch with MIGRATION_CHECKSUM_MISMATCH', async () => {
    const { root, dbFile, backupsDir } = makeWorkspace();
    const customMigrationsDir = path.join(root, 'migrations');
    fs.cpSync(PROJECT_MIGRATIONS_DIR, customMigrationsDir, { recursive: true });

    await initDatabase({
      dbFile,
      migrationsDir: customMigrationsDir,
      backupsDir,
      appVersion: '0.1.0',
    });
    await closeDatabase();

    const initSqlPath = path.join(customMigrationsDir, '20261206193515_init', 'migration.sql');
    fs.appendFileSync(initSqlPath, '\n-- tampered\n', 'utf8');

    await expect(
      runMigrations({
        dbFile,
        migrationsDir: customMigrationsDir,
        backupsDir,
        appVersion: '0.1.0',
      }),
    ).rejects.toMatchObject({ code: 'MIGRATION_CHECKSUM_MISMATCH' });
  });

  it('supports SQLite table-redefinition migrations requiring PRAGMA foreign_keys=OFF', async () => {
    const { root, dbFile, backupsDir } = makeWorkspace();
    const customMigrationsDir = path.join(root, 'migrations');
    fs.cpSync(PROJECT_MIGRATIONS_DIR, customMigrationsDir, { recursive: true });

    const parentChildDir = path.join(customMigrationsDir, '20261207010000_parent_child');
    fs.mkdirSync(parentChildDir, { recursive: true });
    fs.writeFileSync(
      path.join(parentChildDir, 'migration.sql'),
      `CREATE TABLE "Parent" ("id" TEXT NOT NULL PRIMARY KEY, "name" TEXT NOT NULL);
       CREATE TABLE "Child" ("id" TEXT NOT NULL PRIMARY KEY, "parentId" TEXT NOT NULL, FOREIGN KEY ("parentId") REFERENCES "Parent"("id"));
       INSERT INTO "Parent" VALUES ('p1', 'One');
       INSERT INTO "Child" VALUES ('c1', 'p1');`,
      'utf8',
    );

    await initDatabase({
      dbFile,
      migrationsDir: customMigrationsDir,
      backupsDir,
      appVersion: '0.1.0',
    });
    await closeDatabase();

    const redefineDir = path.join(customMigrationsDir, '20261207020000_redefine_parent');
    fs.mkdirSync(redefineDir, { recursive: true });
    fs.writeFileSync(
      path.join(redefineDir, 'migration.sql'),
      `PRAGMA foreign_keys=OFF;
       CREATE TABLE "new_Parent" ("id" TEXT NOT NULL PRIMARY KEY, "name" TEXT NOT NULL, "code" TEXT NOT NULL DEFAULT 'P');
       INSERT INTO "new_Parent" ("id", "name") SELECT "id", "name" FROM "Parent";
       DROP TABLE "Parent";
       ALTER TABLE "new_Parent" RENAME TO "Parent";
       PRAGMA foreign_keys=ON;`,
      'utf8',
    );

    const { prisma } = await initDatabase({
      dbFile,
      migrationsDir: customMigrationsDir,
      backupsDir,
      appVersion: '0.2.0',
    });

    const prismaFk = (await prisma.$queryRawUnsafe('PRAGMA foreign_keys;')) as Array<{
      foreign_keys: bigint | number;
    }>;
    expect(Number(prismaFk[0]?.foreign_keys)).toBe(1);
  });

  it('detects corrupted database file with DB_CORRUPTED and preserves the original file', async () => {
    const { dbFile, backupsDir } = makeWorkspace();
    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    const corruptPayload = Buffer.from('NOT_A_VALID_SQLITE_DATABASE_FILE_CONTENT');
    fs.writeFileSync(dbFile, corruptPayload);

    await expect(
      runMigrations({
        dbFile,
        migrationsDir: PROJECT_MIGRATIONS_DIR,
        backupsDir,
        appVersion: '0.1.0',
      }),
    ).rejects.toMatchObject({ code: 'DB_CORRUPTED' });

    expect(fs.readFileSync(dbFile)).toEqual(corruptPayload);
  });

  it('creates pre-migration backup and restores cleanly if a migration fails', async () => {
    const { root, dbFile, backupsDir } = makeWorkspace();
    const customMigrationsDir = path.join(root, 'migrations');
    fs.cpSync(PROJECT_MIGRATIONS_DIR, customMigrationsDir, { recursive: true });

    await initDatabase({
      dbFile,
      migrationsDir: customMigrationsDir,
      backupsDir,
      appVersion: '0.1.0',
    });
    const { prisma } = await initDatabase({
      dbFile,
      migrationsDir: customMigrationsDir,
      backupsDir,
      appVersion: '0.1.0',
    });
    await prisma.appSetting.create({
      data: { key: 'shop.name', value: 'My Suit Shop' },
    });
    await closeDatabase();

    // Add a broken pending migration
    const brokenDir = path.join(customMigrationsDir, '20261207000000_broken');
    fs.mkdirSync(brokenDir, { recursive: true });
    fs.writeFileSync(path.join(brokenDir, 'migration.sql'), 'INVALID SQL SYNTAX;', 'utf8');

    await expect(
      runMigrations({
        dbFile,
        migrationsDir: customMigrationsDir,
        backupsDir,
        appVersion: '0.2.0',
      }),
    ).rejects.toThrow('failed');

    const backups = fs.readdirSync(backupsDir).filter((f) => f.startsWith('pre-migration-'));
    expect(backups.length).toBe(1);

    // Verify original data survived intact
    const checkDb = new Database(dbFile, { readonly: true });
    const row = checkDb.prepare('SELECT value FROM "AppSetting" WHERE key = ?').get('shop.name') as {
      value: string;
    };
    checkDb.close();
    expect(row.value).toBe('My Suit Shop');
  });

  it('halts startup if an incomplete migration row exists in _prisma_migrations', async () => {
    const { dbFile, backupsDir } = makeWorkspace();
    await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.1.0',
    });
    await closeDatabase();

    const rawDb = new Database(dbFile);
    rawDb
      .prepare(
        `INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "rolled_back_at", "applied_steps_count")
         VALUES ('incomplete-1', 'abc', NULL, '20261207_halfway', NULL, 0)`,
      )
      .run();
    rawDb.close();

    await expect(
      runMigrations({
        dbFile,
        migrationsDir: PROJECT_MIGRATIONS_DIR,
        backupsDir,
        appVersion: '0.1.0',
      }),
    ).rejects.toThrow('incomplete migration');
  });

  it('creates verified online backups and restores them safely', async () => {
    const { dbFile, backupsDir } = makeWorkspace();
    let conn = await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.1.0',
    });

    await conn.prisma.appSetting.create({
      data: { key: 'shop.name', value: 'Original Name' },
    });

    const backupPath = path.join(backupsDir, 'manual-backup.db');
    await createVerifiedBackup(conn.sqliteDb, backupPath);

    await conn.prisma.appSetting.update({
      where: { key: 'shop.name' },
      data: { value: 'Modified Name' },
    });

    await restoreVerifiedBackup({
      backupPath,
      dbFile,
      closeConnections: closeDatabase,
      reopenConnections: async () => {
        conn = await initDatabase({
          dbFile,
          migrationsDir: PROJECT_MIGRATIONS_DIR,
          backupsDir,
          appVersion: '0.1.0',
        });
      },
    });

    const restored = await conn.prisma.appSetting.findUnique({ where: { key: 'shop.name' } });
    expect(restored?.value).toBe('Original Name');
  });

  it('preserves WAL-committed data in safety snapshot and on failed restore', async () => {
    const { root, dbFile, backupsDir } = makeWorkspace();
    let conn = await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.1.0',
    });

    await conn.prisma.appSetting.create({
      data: { key: 'shop.name', value: 'Base Name' },
    });

    const validBackupPath = path.join(backupsDir, 'valid-backup.db');
    await createVerifiedBackup(conn.sqliteDb, validBackupPath);

    // Write new committed data in WAL mode without checkpointing
    await conn.prisma.appSetting.update({
      where: { key: 'shop.name' },
      data: { value: 'WAL Committed Name' },
    });

    // Attempting restore with an invalid backup must preserve the WAL-committed DB
    const badBackupPath = path.join(root, 'corrupt-backup.db');
    fs.writeFileSync(badBackupPath, 'invalid-bytes', 'utf8');

    await expect(
      restoreVerifiedBackup({
        backupPath: badBackupPath,
        dbFile,
        closeConnections: closeDatabase,
        reopenConnections: async () => {
          conn = await initDatabase({
            dbFile,
            migrationsDir: PROJECT_MIGRATIONS_DIR,
            backupsDir,
            appVersion: '0.1.0',
          });
        },
      }),
    ).rejects.toMatchObject({ code: 'BACKUP_INVALID' });

    const stillThere = await conn.prisma.appSetting.findUnique({ where: { key: 'shop.name' } });
    expect(stillThere?.value).toBe('WAL Committed Name');

    // Now perform a valid restore and verify the pre-restore safety snapshot captured WAL data
    const { safetySnapshotPath } = await restoreVerifiedBackup({
      backupPath: validBackupPath,
      dbFile,
      closeConnections: closeDatabase,
      reopenConnections: async () => {
        conn = await initDatabase({
          dbFile,
          migrationsDir: PROJECT_MIGRATIONS_DIR,
          backupsDir,
          appVersion: '0.1.0',
        });
      },
    });

    expect(safetySnapshotPath).not.toBeNull();
    const snapshotDb = new Database(safetySnapshotPath!, { readonly: true });
    const snapshotRow = snapshotDb
      .prepare('SELECT value FROM "AppSetting" WHERE key = ?')
      .get('shop.name') as { value: string };
    snapshotDb.close();
    expect(snapshotRow.value).toBe('WAL Committed Name');
  });
});
