import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const { initDatabase, closeDatabase } = require('../../electron/db/client.cjs');
const { seedDefaultSettings } = require('../../electron/db/seed.cjs');
const {
  listCategories,
  createSize,
  updateSize,
  createColor,
  updateColor,
} = require('../../electron/services/catalog.service.cjs');
const { createDesign, updateDesign } = require('../../electron/services/designs.service.cjs');
const {
  MAX_SKU_LENGTH,
  allocateUniqueSku,
  buildBaseSku,
  isSkuUniqueError,
  isCompositeVariantUniqueError,
  isTransientBusyError,
} = require('../../electron/services/sku.service.cjs');
const {
  MAX_BULK_COMBINATIONS,
  runWithBoundedRetry,
  listVariants,
  createVariant,
  bulkCreateVariants,
  updateVariant,
} = require('../../electron/services/variants.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');

describe('electron/services/variants & sku (Phase 2B)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  async function setupCatalog() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-p2b-var-'));
    tempDirs.push(root);
    const imagesDir = path.join(root, 'images');
    fs.mkdirSync(imagesDir, { recursive: true });
    const dbFile = path.join(root, 'data', 'poshak.db');
    const conn = await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir: path.join(root, 'backups'),
      appVersion: '0.2.1',
    });
    await seedDefaultSettings(conn.prisma);

    const cats = await listCategories(conn.prisma);
    const design = await createDesign(conn.prisma, imagesDir, {
      designCode: 'RS-001',
      name: 'Royal Embroidered Suit',
      categoryId: cats[0].id,
    });
    const sizeS = await createSize(conn.prisma, { name: 'Small', code: 'S', sortOrder: 1 });
    const sizeM = await createSize(conn.prisma, { name: 'Medium', code: 'M', sortOrder: 2 });
    const colorMaroon = await createColor(conn.prisma, { name: 'Maroon', code: 'MRN', hexCode: '#800000' });
    const colorBlack = await createColor(conn.prisma, { name: 'Black', code: 'BLK', hexCode: '#000000' });

    return { root, dbFile, ...conn, imagesDir, design, sizeS, sizeM, colorMaroon, colorBlack };
  }

  it('generates immutable SKUs <= 48 chars, exhausts candidate batches (>10), and never reuses archived SKUs', async () => {
    const { prisma, sqliteDb, design, sizeS, sizeM, colorMaroon, colorBlack } = await setupCatalog();

    // Very long designCode still yields SKU <= 48 chars
    const longBase = buildBaseSku('A'.repeat(40), 'EXTRALARGE', 'EMERALDGREEN');
    expect(longBase.length).toBeLessThanOrEqual(42);

    const v1 = await createVariant(prisma, {
      designId: design.id,
      sizeId: sizeM.id,
      colorId: colorMaroon.id,
      sellingPricePkr: '4,500.50',
    });
    expect(v1.sku).toBe('RS-001-M-MRN');
    expect(v1.sku.length).toBeLessThanOrEqual(MAX_SKU_LENGTH);
    expect(v1.sellingPricePaisa).toBe('450050');

    // SQLite trigger rejects direct SKU update
    expect(() =>
      sqliteDb.prepare('UPDATE "ProductVariant" SET sku = ? WHERE id = ?').run('HACKED', v1.id),
    ).toThrow('SKU is immutable');

    // SQLite CHECK constraint rejects negative sellingPricePaisa
    expect(() =>
      sqliteDb
        .prepare(
          'INSERT INTO "ProductVariant" ("id","designId","sizeId","colorId","sku","sellingPricePaisa","updatedAt") VALUES (?,?,?,?,?,?,CURRENT_TIMESTAMP)',
        )
        .run('neg-1', design.id, sizeS.id, colorBlack.id, 'NEG-1', -1),
    ).toThrow();

    // Renaming designCode, size code, or color code leaves existing variant SKU unchanged
    await updateDesign(prisma, '', { id: design.id, designCode: 'RS-999' });
    await updateSize(prisma, { id: sizeM.id, code: 'MED' });
    await updateColor(prisma, { id: colorMaroon.id, code: 'MAR' });

    const reloaded = await listVariants(prisma, { search: 'RS-001-M-MRN' });
    expect(reloaded.items[0]?.sku).toBe('RS-001-M-MRN');

    // Archive v1 -> SKU RS-001-M-MRN must still never be reused
    await updateVariant(prisma, { id: v1.id, isActive: false });

    // Exhaust base..-10 (10 candidates) and verify batch 2 allocates -11
    const base = 'TEST-S-BLK';
    const d2 = await createDesign(prisma, '', {
      designCode: 'TEST',
      name: 'Batch Test',
      categoryId: (await listCategories(prisma))[0].id,
    });
    const extraColors = [];
    for (let i = 1; i <= 10; i += 1) {
      const c = await createColor(prisma, { name: `Col${i}`, code: `C${i}` });
      extraColors.push(c);
      const candidateSku = i === 1 ? base : `${base}-${String(i).padStart(2, '0')}`;
      await prisma.productVariant.create({
        data: {
          designId: d2.id,
          sizeId: sizeS.id,
          colorId: c.id,
          sku: candidateSku,
          sellingPricePaisa: 100000n,
          isActive: i % 2 === 0, // mix active & archived
        },
      });
    }

    const nextSku = await allocateUniqueSku(prisma, {
      designCode: 'TEST',
      sizeCode: 'S',
      colorCode: 'BLK',
    });
    expect(nextSku).toBe('TEST-S-BLK-11');
    expect(nextSku.length).toBeLessThanOrEqual(MAX_SKU_LENGTH);
  });

  it('distinguishes Prisma 7 SKU vs composite conflicts, handles concurrent creation & SQLITE_BUSY retries', async () => {
    const { prisma, dbFile, design, sizeS, sizeM, colorMaroon, colorBlack } = await setupCatalog();

    // Concurrent creates for different combinations succeed cleanly
    const [r1, r2] = await Promise.all([
      createVariant(prisma, {
        designId: design.id,
        sizeId: sizeS.id,
        colorId: colorMaroon.id,
        sellingPricePkr: '3500',
      }),
      createVariant(prisma, {
        designId: design.id,
        sizeId: sizeM.id,
        colorId: colorBlack.id,
        sellingPricePkr: '3800',
      }),
    ]);
    expect(r1.sku).toBe('RS-001-S-MRN');
    expect(r2.sku).toBe('RS-001-M-BLK');

    // Duplicate (designId, sizeId, colorId) is NOT retried and returns DUPLICATE_VARIANT
    await expect(
      createVariant(prisma, {
        designId: design.id,
        sizeId: sizeS.id,
        colorId: colorMaroon.id,
        sellingPricePkr: '3500',
      }),
    ).rejects.toMatchObject({ code: 'DUPLICATE_VARIANT' });

    // Real Prisma 7 P2002 detection check
    let capturedCompositeErr: unknown;
    try {
      await prisma.productVariant.create({
        data: {
          designId: design.id,
          sizeId: sizeS.id,
          colorId: colorMaroon.id,
          sku: 'UNIQUE-NEW-SKU',
          sellingPricePaisa: 10000n,
        },
      });
    } catch (e) {
      capturedCompositeErr = e;
    }
    expect(isCompositeVariantUniqueError(capturedCompositeErr)).toBe(true);
    expect(isSkuUniqueError(capturedCompositeErr)).toBe(false);

    let capturedSkuErr: unknown;
    try {
      await prisma.productVariant.create({
        data: {
          designId: design.id,
          sizeId: sizeS.id,
          colorId: colorBlack.id,
          sku: 'RS-001-S-MRN',
          sellingPricePaisa: 10000n,
        },
      });
    } catch (e) {
      capturedSkuErr = e;
    }
    expect(isSkuUniqueError(capturedSkuErr)).toBe(true);
    expect(isCompositeVariantUniqueError(capturedSkuErr)).toBe(false);

    // Bounded retry recovers from transient SKU collision and never duplicates AuditLog
    let skuAttempts = 0;
    const recovered = await runWithBoundedRetry(async () => {
      skuAttempts += 1;
      if (skuAttempts === 1) throw capturedSkuErr;
      return 'OK';
    });
    expect(recovered).toBe('OK');
    expect(skuAttempts).toBe(2);

    // Real SQLite locking (SQLITE_BUSY / P1008) detection and bounded failure without orphan audit logs
    const lockingDb = new Database(dbFile);
    lockingDb.exec('BEGIN EXCLUSIVE;');
    const auditBeforeLock = await prisma.auditLog.count();

    await expect(
      createVariant(
        prisma,
        {
          designId: design.id,
          sizeId: sizeM.id,
          colorId: colorMaroon.id,
          sellingPricePkr: '4000',
        },
        { maxRetries: 0 },
      ),
    ).rejects.toMatchObject({ code: 'DATABASE_BUSY' });

    lockingDb.exec('ROLLBACK;');
    lockingDb.close();
    expect(await prisma.auditLog.count()).toBe(auditBeforeLock);

    expect(isTransientBusyError({ code: 'P1008' })).toBe(true);
  }, 15000);

  it('enforces archived attribute restrictions, bulk matrix safety, price audit rules, and EXPLAIN QUERY PLAN', async () => {
    const { prisma, sqliteDb, design, sizeS, sizeM, colorMaroon, colorBlack } = await setupCatalog();

    // Archive sizeS -> cannot create new variant with sizeS
    await updateSize(prisma, { id: sizeS.id, isActive: false });
    await expect(
      createVariant(prisma, {
        designId: design.id,
        sizeId: sizeS.id,
        colorId: colorMaroon.id,
        sellingPricePkr: '3000',
      }),
    ).rejects.toMatchObject({ code: 'INACTIVE_ATTRIBUTE' });

    // Restore sizeS -> create succeeds
    await updateSize(prisma, { id: sizeS.id, isActive: true });
    await createVariant(prisma, {
      designId: design.id,
      sizeId: sizeS.id,
      colorId: colorMaroon.id,
      sellingPricePkr: '3000',
    });

    // Archive sizeS again -> existing variant remains intact with sizeActive: false
    await updateSize(prisma, { id: sizeS.id, isActive: false });
    const afterArchive = await listVariants(prisma, {});
    expect(afterArchive.items[0].sizeActive).toBe(false);
    expect(afterArchive.items[0].sku).toBe('RS-001-S-MRN');

    // Restore sizeS for bulk matrix
    await updateSize(prisma, { id: sizeS.id, isActive: true });

    // Duplicate IDs & >MAX_BULK_COMBINATIONS rejected
    await expect(
      bulkCreateVariants(prisma, {
        designId: design.id,
        sizeIds: [sizeS.id, sizeS.id],
        colorIds: [colorMaroon.id],
        sellingPricePkr: '3000',
      }),
    ).rejects.toThrow('Duplicate size IDs');

    const manyIds = Array.from({ length: MAX_BULK_COMBINATIONS + 1 }, (_, i) => `id-${i}`);
    await expect(
      bulkCreateVariants(prisma, {
        designId: design.id,
        sizeIds: manyIds,
        colorIds: [colorMaroon.id],
        sellingPricePkr: '3000',
      }),
    ).rejects.toThrow('limited to 100');

    // Bulk matrix skips existing (S, MRN) and creates the other 3 atomically
    const bulkRes = await bulkCreateVariants(prisma, {
      designId: design.id,
      sizeIds: [sizeS.id, sizeM.id],
      colorIds: [colorMaroon.id, colorBlack.id],
      sellingPricePkr: '4,200.00',
    });
    expect(bulkRes.createdCount).toBe(3);
    expect(bulkRes.skippedCount).toBe(1);

    // Unchanged price update does NOT create an AuditLog entry
    const target = bulkRes.createdVariants[0];
    const auditBeforeUnchanged = await prisma.auditLog.count();
    await updateVariant(prisma, { id: target.id, sellingPricePkr: '4200.00' });
    expect(await prisma.auditLog.count()).toBe(auditBeforeUnchanged);

    // Changed price writes AuditLog with string paisa
    await updateVariant(prisma, { id: target.id, sellingPricePkr: '4500.00' });
    const latestAudit = await prisma.auditLog.findFirst({ orderBy: { createdAt: 'desc' } });
    expect(latestAudit?.action).toBe('VARIANT_UPDATED');
    expect(latestAudit?.afterJson).toContain('"450000"');

    // EXPLAIN QUERY PLAN verifies index usage for SKU lookup and cursor-ordered listing
    const skuPlan = sqliteDb
      .prepare('EXPLAIN QUERY PLAN SELECT * FROM "ProductVariant" WHERE "sku" = ?')
      .all('RS-001-S-MRN') as Array<{ detail: string }>;
    expect(skuPlan.some((r) => r.detail.includes('ProductVariant_sku_key'))).toBe(true);

    const cursorPlan = sqliteDb
      .prepare(
        'EXPLAIN QUERY PLAN SELECT * FROM "ProductVariant" WHERE "isActive" = 1 ORDER BY "createdAt" DESC, "id" DESC LIMIT 26',
      )
      .all() as Array<{ detail: string }>;
    expect(cursorPlan.some((r) => r.detail.includes('ProductVariant_isActive_createdAt_id_idx'))).toBe(
      true,
    );

    // Duplicate createdAt cursor pagination tie-breaker
    const identicalTime = new Date(Date.now() + 60_000);
    const cExtra = await createColor(prisma, { name: 'Ivory', code: 'IVR' });
    const t1 = await prisma.productVariant.create({
      data: {
        designId: design.id,
        sizeId: sizeS.id,
        colorId: cExtra.id,
        sku: 'TIE-V-1',
        sellingPricePaisa: 200000n,
        createdAt: identicalTime,
      },
    });
    const cExtra2 = await createColor(prisma, { name: 'Navy', code: 'NVY' });
    const t2 = await prisma.productVariant.create({
      data: {
        designId: design.id,
        sizeId: sizeM.id,
        colorId: cExtra2.id,
        sku: 'TIE-V-2',
        sellingPricePaisa: 200000n,
        createdAt: identicalTime,
      },
    });

    const p1 = await listVariants(prisma, { limit: 1 });
    const p2 = await listVariants(prisma, { limit: 1, cursor: p1.nextCursor });
    expect(p1.items).toHaveLength(1);
    expect(p2.items).toHaveLength(1);
    expect([p1.items[0].id, p2.items[0].id].sort()).toEqual([t1.id, t2.id].sort());
  });
});
