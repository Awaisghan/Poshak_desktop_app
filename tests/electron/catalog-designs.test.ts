import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { initDatabase, closeDatabase } = require('../../electron/db/client.cjs');
const { seedDefaultSettings } = require('../../electron/db/seed.cjs');
const {
  listCategories,
  createCategory,
  updateCategory,
  createSize,
  listSizes,
  createColor,
  listColors,
} = require('../../electron/services/catalog.service.cjs');
const {
  listDesigns,
  createDesign,
  updateDesign,
  getDesignImageDataUrl,
} = require('../../electron/services/designs.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');

const VALID_PNG_BASE64 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]).toString('base64');

describe('electron/services/catalog & designs (Phase 2A)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  async function setupDb() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-p2a-cat-'));
    tempDirs.push(root);
    const imagesDir = path.join(root, 'images');
    fs.mkdirSync(imagesDir, { recursive: true });
    const { prisma } = await initDatabase({
      dbFile: path.join(root, 'data', 'poshak.db'),
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir: path.join(root, 'backups'),
      appVersion: '0.2.0',
    });
    await seedDefaultSettings(prisma);
    return { root, prisma, imagesDir };
  }

  it('seeds default categories idempotently and manages custom categories, sizes, and colors', async () => {
    const { prisma } = await setupDb();
    await seedDefaultSettings(prisma);

    const cats = await listCategories(prisma);
    expect(cats.length).toBeGreaterThanOrEqual(5);

    const customCat = await createCategory(prisma, { name: 'Winter Khaddar', code: 'wkd' });
    expect(customCat.code).toBe('WKD');
    await expect(createCategory(prisma, { name: 'Winter Khaddar', code: 'WKD2' })).rejects.toMatchObject({
      code: 'DUPLICATE_ENTRY',
    });

    await updateCategory(prisma, { id: customCat.id, isActive: false });
    expect((await listCategories(prisma)).some((c: { id: string }) => c.id === customCat.id)).toBe(false);

    const sizeM = await createSize(prisma, { name: 'Medium', code: 'm', sortOrder: 2 });
    expect(sizeM.code).toBe('M');
    expect(await listSizes(prisma)).toHaveLength(1);

    const colorMaroon = await createColor(prisma, { name: 'Maroon', code: 'mrn', hexCode: '#800000' });
    expect(colorMaroon.code).toBe('MRN');
    expect(await listColors(prisma)).toHaveLength(1);
  });

  it('creates/updates ProductDesigns with cursor pagination, orphan cleanup, and ON DELETE RESTRICT', async () => {
    const { prisma, imagesDir } = await setupDb();
    const cats = await listCategories(prisma);
    const catId = cats[0].id;

    const d1 = await createDesign(prisma, imagesDir, {
      designCode: 'gl-101',
      name: 'Gul Ahmed Floral',
      categoryId: catId,
      brand: 'Gul Ahmed',
      fabric: 'Lawn',
      imageBase64: VALID_PNG_BASE64,
    });
    expect(d1.designCode).toBe('GL-101');
    expect(d1.imagePath).not.toBeNull();
    expect(getDesignImageDataUrl(imagesDir, d1.imagePath!)).toContain('data:image/png;base64,');

    // Duplicate designCode with image must fail AND clean up newly written image file
    const beforeFiles = fs.readdirSync(imagesDir);
    await expect(
      createDesign(prisma, imagesDir, {
        designCode: 'GL-101',
        name: 'Duplicate',
        categoryId: catId,
        imageBase64: VALID_PNG_BASE64,
      }),
    ).rejects.toMatchObject({ code: 'DUPLICATE_ENTRY' });
    expect(fs.readdirSync(imagesDir)).toEqual(beforeFiles);

    // Replace image -> old image deleted, new image kept
    const oldImg = d1.imagePath!;
    const updated = await updateDesign(prisma, imagesDir, {
      id: d1.id,
      name: 'Gul Ahmed Floral v2',
      imageBase64: VALID_PNG_BASE64,
    });
    expect(updated.imagePath).not.toBe(oldImg);
    expect(fs.existsSync(path.join(imagesDir, oldImg))).toBe(false);
    expect(fs.existsSync(path.join(imagesDir, updated.imagePath!))).toBe(true);

    // Create 2 more designs and verify cursor pagination
    await createDesign(prisma, imagesDir, { designCode: 'GL-102', name: 'Summer Breeze', categoryId: catId });
    await createDesign(prisma, imagesDir, { designCode: 'GL-103', name: 'Royal Silk', categoryId: catId });

    const page1 = await listDesigns(prisma, { limit: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await listDesigns(prisma, { limit: 2, cursor: page1.nextCursor });
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();

    // ON DELETE RESTRICT: referenced category cannot be deleted
    await expect(prisma.$executeRawUnsafe(`DELETE FROM "ProductCategory" WHERE id = '${catId}'`)).rejects.toThrow();
  });

  it('paginates ProductDesigns deterministically when multiple records share identical createdAt', async () => {
    const { prisma } = await setupDb();
    const cats = await listCategories(prisma);
    const catId = cats[0].id;
    const identicalTime = new Date('2026-12-08T12:00:00.000Z');

    const a = await prisma.productDesign.create({
      data: {
        designCode: 'TIE-01',
        name: 'Tie Design A',
        categoryId: catId,
        createdAt: identicalTime,
      },
    });
    const b = await prisma.productDesign.create({
      data: {
        designCode: 'TIE-02',
        name: 'Tie Design B',
        categoryId: catId,
        createdAt: identicalTime,
      },
    });

    const page1 = await listDesigns(prisma, { limit: 1 });
    expect(page1.items).toHaveLength(1);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await listDesigns(prisma, { limit: 1, cursor: page1.nextCursor });
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();

    const returnedIds = [page1.items[0].id, page2.items[0].id].sort();
    expect(returnedIds).toEqual([a.id, b.id].sort());
  });

  it('preserves OwnerAccount, AppSetting, AuditLog, and AuditLog triggers across Phase 2A migration', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-p2a-mig-'));
    tempDirs.push(root);

    const partialMigrations = path.join(root, 'migrations');
    for (const mig of ['20261206193515_init', '20261206200330_add_owner_account']) {
      fs.mkdirSync(path.join(partialMigrations, mig), { recursive: true });
      fs.copyFileSync(
        path.join(PROJECT_MIGRATIONS_DIR, mig, 'migration.sql'),
        path.join(partialMigrations, mig, 'migration.sql'),
      );
    }

    const dbFile = path.join(root, 'data', 'poshak.db');
    const backupsDir = path.join(root, 'backups');

    const conn1 = await initDatabase({
      dbFile,
      migrationsDir: partialMigrations,
      backupsDir,
      appVersion: '0.1.5',
    });
    await conn1.prisma.appSetting.create({ data: { key: 'shop.name', value: 'Preserved Shop' } });
    await conn1.prisma.ownerAccount.create({
      data: { email: 'owner@poshak.pk', passwordHash: '$2a$12$examplehash' },
    });
    const log = await conn1.prisma.auditLog.create({
      data: { action: 'PRE_2A_EVENT', entityType: 'System', entityId: null },
    });
    await closeDatabase();

    // Add Phase 2A migration
    const mig2a = '20261206203831_add_catalog_phase2a';
    fs.mkdirSync(path.join(partialMigrations, mig2a), { recursive: true });
    fs.copyFileSync(
      path.join(PROJECT_MIGRATIONS_DIR, mig2a, 'migration.sql'),
      path.join(partialMigrations, mig2a, 'migration.sql'),
    );

    const conn2 = await initDatabase({
      dbFile,
      migrationsDir: partialMigrations,
      backupsDir,
      appVersion: '0.2.0',
    });

    expect((await conn2.prisma.appSetting.findUnique({ where: { key: 'shop.name' } }))?.value).toBe(
      'Preserved Shop',
    );
    expect((await conn2.prisma.ownerAccount.findFirst())?.email).toBe('owner@poshak.pk');
    expect(await conn2.prisma.auditLog.findUnique({ where: { id: log.id } })).not.toBeNull();

    // AuditLog immutability triggers still reject UPDATE/DELETE
    expect(() =>
      conn2.sqliteDb.prepare('DELETE FROM "AuditLog" WHERE id = ?').run(log.id),
    ).toThrow('AuditLog is immutable');
  });
});
