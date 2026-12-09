import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { initDatabase, closeDatabase } = require('../../electron/db/client.cjs');
const { seedDefaultSettings } = require('../../electron/db/seed.cjs');
const { listSettings, updateSettings } = require('../../electron/services/settings.service.cjs');
const {
  listAuditLogs,
  recordAudit,
  sanitizeAuditData,
} = require('../../electron/services/audit.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');

describe('electron/services (settings & audit)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  async function setupDb() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-settings-test-'));
    tempDirs.push(root);
    const { prisma } = await initDatabase({
      dbFile: path.join(root, 'data', 'poshak.db'),
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir: path.join(root, 'backups'),
      appVersion: '0.1.0',
    });
    await seedDefaultSettings(prisma);
    return prisma;
  }

  it('seeds default settings idempotently and rejects unknown keys', async () => {
    const prisma = await setupDb();
    await seedDefaultSettings(prisma);

    const all = await listSettings(prisma);
    expect(all.find((s: { key: string }) => s.key === 'shop.name')?.value).toBe('POSHAK');

    await expect(
      updateSettings(prisma, [{ key: 'unknown.hackedKey', value: '123' }]),
    ).rejects.toThrow('Unknown setting key');

    await expect(
      updateSettings(prisma, [{ key: 'backup.retentionCount', value: '999' }]),
    ).rejects.toThrow();
  });

  it('updates settings transactionally and records AuditLog snapshots', async () => {
    const prisma = await setupDb();

    const result = await updateSettings(prisma, [
      { key: 'shop.name', value: 'Al-Noor Suits' },
      { key: 'shop.city', value: 'Lahore' },
    ]);
    expect(result.updatedKeys).toEqual(['shop.name', 'shop.city']);

    const logs = await listAuditLogs(prisma, { limit: 10 });
    expect(logs.items).toHaveLength(2);
    expect(logs.items[0].action).toBe('SETTING_UPDATED');
    expect(logs.items[0].entityType).toBe('AppSetting');
  });

  it('redacts sensitive fields and paginates audit logs stably with keyset cursor', async () => {
    const prisma = await setupDb();

    expect(sanitizeAuditData({ shopName: 'POSHAK', apiKey: 'secret-123', pin: '0000' })).toEqual({
      shopName: 'POSHAK',
      apiKey: '[REDACTED]',
      pin: '[REDACTED]',
    });

    for (let i = 1; i <= 5; i += 1) {
      await recordAudit(prisma, {
        action: `TEST_${i}`,
        entityType: 'System',
        entityId: null,
        after: { step: i },
      });
    }

    const page1 = await listAuditLogs(prisma, { limit: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await listAuditLogs(prisma, { limit: 2, cursor: page1.nextCursor });
    expect(page2.items).toHaveLength(2);

    const page3 = await listAuditLogs(prisma, { limit: 2, cursor: page2.nextCursor });
    expect(page3.items).toHaveLength(1);
    expect(page3.nextCursor).toBeNull();

    const allIds = [...page1.items, ...page2.items, ...page3.items].map((i) => i.id);
    expect(new Set(allIds).size).toBe(5);
  });
});
