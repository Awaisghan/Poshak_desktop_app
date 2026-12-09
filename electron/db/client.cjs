const Database = require('better-sqlite3');
const { PrismaClient } = require('@prisma/client');
const { PrismaBetterSqlite3 } = require('@prisma/adapter-better-sqlite3');
const { AppError } = require('../utils/errors.cjs');
const { runMigrations } = require('./migrator.cjs');

/** @type {{ sqliteDb: import('better-sqlite3').Database, prisma: PrismaClient, dbFile: string } | null} */
let activeConnection = null;

/**
 * Initializes SQLite, runs pending Prisma-compatible migrations, configures
 * WAL + foreign_keys + busy_timeout, and creates the PrismaClient singleton.
 *
 * @param {{
 *   dbFile: string,
 *   migrationsDir: string,
 *   backupsDir: string,
 *   appVersion: string,
 *   logger?: { info: Function, warn: Function, error: Function },
 * }} opts
 */
async function initDatabase(opts) {
  if (activeConnection) {
    return activeConnection;
  }

  const { dbFile, migrationsDir, backupsDir, appVersion, logger } = opts;

  await runMigrations({
    dbFile,
    migrationsDir,
    backupsDir,
    appVersion,
    logger,
  });

  const sqliteDb = new Database(dbFile);
  sqliteDb.pragma('journal_mode = WAL');
  sqliteDb.pragma('synchronous = NORMAL');
  sqliteDb.pragma('foreign_keys = ON');
  sqliteDb.pragma('busy_timeout = 5000');

  const integrity = sqliteDb.pragma('integrity_check', { simple: true });
  if (integrity !== 'ok') {
    sqliteDb.close();
    throw new AppError('DB_CORRUPTED', 'SQLite integrity_check failed after startup.');
  }

  const adapter = new PrismaBetterSqlite3({ url: `file:${dbFile}` });
  const prisma = new PrismaClient({ adapter });

  // Ensure Prisma's internal SQLite connection also enforces foreign_keys and busy_timeout
  await prisma.$executeRawUnsafe('PRAGMA foreign_keys = ON;');
  await prisma.$executeRawUnsafe('PRAGMA busy_timeout = 5000;');
  await prisma.$queryRawUnsafe('PRAGMA journal_mode = WAL;');

  activeConnection = { sqliteDb, prisma, dbFile };
  return activeConnection;
}

function getDatabase() {
  if (!activeConnection) {
    throw new AppError('DB_NOT_INITIALIZED', 'Database connection has not been initialized.');
  }
  return activeConnection;
}

/**
 * Cleanly checkpoints WAL and closes Prisma and better-sqlite3 connections.
 */
async function closeDatabase() {
  if (!activeConnection) return;

  const { prisma, sqliteDb } = activeConnection;
  activeConnection = null;

  try {
    await prisma.$disconnect();
  } catch {
    // ignore disconnect errors during shutdown
  }

  try {
    sqliteDb.pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    // ignore checkpoint error
  }

  try {
    sqliteDb.close();
  } catch {
    // ignore close error
  }
}

module.exports = {
  initDatabase,
  getDatabase,
  closeDatabase,
};
