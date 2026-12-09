import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { initDatabase, closeDatabase } = require('../../electron/db/client.cjs');
const {
  RESTORE_JOURNAL_FILENAME,
  createWorkspaceBackup,
  recoverInterruptedRestore,
  restoreWorkspaceBackup,
  verifyWorkspaceBundle,
} = require('../../electron/db/backup.cjs');
const {
  MAX_IMAGE_BYTES,
  saveProductImage,
  readProductImageDataUrl,
  deleteProductImage,
} = require('../../electron/services/image.service.cjs');

const PROJECT_MIGRATIONS_DIR = path.resolve('prisma/migrations');

// Minimal valid 1x1 PNG bytes
const VALID_PNG_BASE64 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]).toString('base64');

describe('electron/services/image & workspace backup/restore', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await closeDatabase();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  function makeWorkspace() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-p2a-backup-'));
    tempDirs.push(root);
    return {
      root,
      dataDir: path.join(root, 'data'),
      dbFile: path.join(root, 'data', 'poshak.db'),
      backupsDir: path.join(root, 'backups'),
      imagesDir: path.join(root, 'images'),
    };
  }

  it('validates images by magic bytes, enforces 2MB limit, blocks traversal, and previews safely', () => {
    const { imagesDir } = makeWorkspace();

    const saved = saveProductImage(imagesDir, `data:image/png;base64,${VALID_PNG_BASE64}`);
    expect(saved.mime).toBe('image/png');
    expect(saved.filename).toMatch(/\.png$/);

    const preview = readProductImageDataUrl(imagesDir, saved.filename);
    expect(preview).toBe(`data:image/png;base64,${VALID_PNG_BASE64}`);

    // Disguised HTML/SVG payload must be rejected even with image data URI prefix
    const fakePayload = Buffer.from('<svg><script>alert(1)</script></svg>').toString('base64');
    expect(() => saveProductImage(imagesDir, `data:image/jpeg;base64,${fakePayload}`)).toThrow(
      'Only valid JPEG, PNG, and WebP images are supported.',
    );

    // >2MB payload must be rejected
    const oversized = Buffer.alloc(MAX_IMAGE_BYTES + 1, 0xff).toString('base64');
    expect(() => saveProductImage(imagesDir, oversized)).toThrow('must not exceed 2 MB');

    // Path traversal must be rejected
    expect(() => readProductImageDataUrl(imagesDir, '../secret.png')).toThrow('Invalid product image');

    // Symlink rejection during read and delete (must not read or delete target outside imagesDir)
    const outsideTarget = path.join(path.dirname(imagesDir), 'outside-secret.png');
    fs.writeFileSync(outsideTarget, Buffer.from(VALID_PNG_BASE64, 'base64'));
    const symlinkPath = path.join(imagesDir, 'linked.png');
    fs.symlinkSync(outsideTarget, symlinkPath);

    expect(() => readProductImageDataUrl(imagesDir, 'linked.png')).toThrow(
      'Symbolic links are not allowed',
    );
    expect(() => deleteProductImage(imagesDir, 'linked.png')).toThrow(
      'Symbolic links are not allowed',
    );
    expect(fs.existsSync(outsideTarget)).toBe(true);

    deleteProductImage(imagesDir, saved.filename);
    expect(readProductImageDataUrl(imagesDir, saved.filename)).toBeNull();
  });

  it('rejects symlinks, unlisted files, path traversal, and duplicate keys in backup manifest', async () => {
    const { root, dbFile, backupsDir, imagesDir } = makeWorkspace();
    const conn = await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.2.0',
    });
    const img1 = saveProductImage(imagesDir, VALID_PNG_BASE64);
    const validBundle = path.join(backupsDir, 'valid-bundle');
    await createWorkspaceBackup({
      sqliteDb: conn.sqliteDb,
      imagesDir,
      destBundleDir: validBundle,
      appVersion: '0.2.0',
    });

    // 1. Symlink inside backup images/
    const symlinkBundle = path.join(backupsDir, 'symlink-bundle');
    fs.cpSync(validBundle, symlinkBundle, { recursive: true });
    const outsideFile = path.join(root, 'outside.png');
    fs.writeFileSync(outsideFile, 'x');
    fs.symlinkSync(outsideFile, path.join(symlinkBundle, 'images', 'evil-link.png'));
    expect(() => verifyWorkspaceBundle(symlinkBundle)).toThrow('Symbolic link not permitted');

    // 2. Extra unlisted file inside backup images/
    const extraFileBundle = path.join(backupsDir, 'extra-file-bundle');
    fs.cpSync(validBundle, extraFileBundle, { recursive: true });
    fs.writeFileSync(path.join(extraFileBundle, 'images', 'unlisted.png'), 'extra');
    expect(() => verifyWorkspaceBundle(extraFileBundle)).toThrow('Unexpected unlisted file');

    // 3. Path traversal in manifest.json
    const traversalBundle = path.join(backupsDir, 'traversal-bundle');
    fs.cpSync(validBundle, traversalBundle, { recursive: true });
    const manifestPath = path.join(traversalBundle, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.images['../escape.png'] = manifest.images[img1.filename];
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    expect(() => verifyWorkspaceBundle(traversalBundle)).toThrow('Invalid image filename');

    // 4. Duplicate key in raw manifest.json
    const dupBundle = path.join(backupsDir, 'dup-bundle');
    fs.cpSync(validBundle, dupBundle, { recursive: true });
    const dupManifestPath = path.join(dupBundle, 'manifest.json');
    const rawDup = fs
      .readFileSync(dupManifestPath, 'utf8')
      .replace(
        `"${img1.filename}":`,
        `"${img1.filename}": "${manifest.images[img1.filename]}",\n    "${img1.filename}":`,
      );
    fs.writeFileSync(dupManifestPath, rawDup);
    expect(() => verifyWorkspaceBundle(dupBundle)).toThrow('duplicate image keys');
  });

  it('creates workspace bundle backup (DB + images) and restores cleanly, rejecting corrupted images', async () => {
    const { dataDir, dbFile, backupsDir, imagesDir } = makeWorkspace();
    let conn = await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.2.0',
    });

    await conn.prisma.appSetting.create({ data: { key: 'shop.name', value: 'Bundle Shop' } });
    const img1 = saveProductImage(imagesDir, VALID_PNG_BASE64);

    const bundleDir = path.join(backupsDir, 'bundle-1');
    await createWorkspaceBackup({
      sqliteDb: conn.sqliteDb,
      imagesDir,
      destBundleDir: bundleDir,
      appVersion: '0.2.0',
    });

    // Mutate live DB and images
    await conn.prisma.appSetting.update({
      where: { key: 'shop.name' },
      data: { value: 'Changed Shop' },
    });
    deleteProductImage(imagesDir, img1.filename);
    const img2 = saveProductImage(imagesDir, VALID_PNG_BASE64);

    // Corrupt a copy of bundle and verify restore rejects without mutating live state
    const badBundleDir = path.join(backupsDir, 'bad-bundle');
    fs.cpSync(bundleDir, badBundleDir, { recursive: true });
    fs.writeFileSync(path.join(badBundleDir, 'images', img1.filename), 'corrupted');

    await expect(
      restoreWorkspaceBackup({
        bundleDir: badBundleDir,
        dataDir,
        dbFile,
        imagesDir,
        closeConnections: closeDatabase,
        reopenConnections: async () => {
          conn = await initDatabase({
            dbFile,
            migrationsDir: PROJECT_MIGRATIONS_DIR,
            backupsDir,
            appVersion: '0.2.0',
          });
        },
      }),
    ).rejects.toThrow('Corrupted image');

    // Live state must remain intact after failed restore
    expect((await conn.prisma.appSetting.findUnique({ where: { key: 'shop.name' } }))?.value).toBe(
      'Changed Shop',
    );
    expect(fs.existsSync(path.join(imagesDir, img2.filename))).toBe(true);

    // Now restore valid bundle
    await restoreWorkspaceBackup({
      bundleDir,
      dataDir,
      dbFile,
      imagesDir,
      closeConnections: closeDatabase,
      reopenConnections: async () => {
        conn = await initDatabase({
          dbFile,
          migrationsDir: PROJECT_MIGRATIONS_DIR,
          backupsDir,
          appVersion: '0.2.0',
        });
      },
    });

    expect((await conn.prisma.appSetting.findUnique({ where: { key: 'shop.name' } }))?.value).toBe(
      'Bundle Shop',
    );
    expect(fs.existsSync(path.join(imagesDir, img1.filename))).toBe(true);
    expect(fs.existsSync(path.join(imagesDir, img2.filename))).toBe(false);
  });

  it('recovers/rolls back both DB and images when restore is interrupted between DB and image replacement', async () => {
    const { dataDir, dbFile, backupsDir, imagesDir } = makeWorkspace();
    let conn = await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.2.0',
    });

    await conn.prisma.appSetting.create({ data: { key: 'shop.name', value: 'V1 Shop' } });
    const imgV1 = saveProductImage(imagesDir, VALID_PNG_BASE64);
    const bundleV1 = path.join(backupsDir, 'bundle-v1');
    await createWorkspaceBackup({
      sqliteDb: conn.sqliteDb,
      imagesDir,
      destBundleDir: bundleV1,
      appVersion: '0.2.0',
    });

    // Advance live state to V2
    await conn.prisma.appSetting.update({ where: { key: 'shop.name' }, data: { value: 'V2 Shop' } });
    deleteProductImage(imagesDir, imgV1.filename);
    const imgV2 = saveProductImage(imagesDir, VALID_PNG_BASE64);

    // Simulate crash right before REPLACING_IMAGES (after DB was already replaced with V1!)
    await expect(
      restoreWorkspaceBackup({
        bundleDir: bundleV1,
        dataDir,
        dbFile,
        imagesDir,
        closeConnections: closeDatabase,
        reopenConnections: async () => {
          conn = await initDatabase({
            dbFile,
            migrationsDir: PROJECT_MIGRATIONS_DIR,
            backupsDir,
            appVersion: '0.2.0',
          });
        },
        onBeforeStage: (stage: string) => {
          if (stage === 'REPLACING_IMAGES') {
            throw new Error('SIMULATED_CRASH_BEFORE_IMAGE_REPLACE');
          }
        },
      }),
    ).rejects.toThrow('SIMULATED_CRASH_BEFORE_IMAGE_REPLACE');

    // Reopen and verify BOTH DB and images rolled back consistently to V2
    conn = await initDatabase({
      dbFile,
      migrationsDir: PROJECT_MIGRATIONS_DIR,
      backupsDir,
      appVersion: '0.2.0',
    });
    expect((await conn.prisma.appSetting.findUnique({ where: { key: 'shop.name' } }))?.value).toBe(
      'V2 Shop',
    );
    expect(fs.existsSync(path.join(imagesDir, imgV2.filename))).toBe(true);
    expect(fs.existsSync(path.join(imagesDir, imgV1.filename))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, RESTORE_JOURNAL_FILENAME))).toBe(false);

    // Also test startup recovery when restore-journal.json has missing safety snapshot -> blocks startup
    fs.writeFileSync(
      path.join(dataDir, RESTORE_JOURNAL_FILENAME),
      JSON.stringify({ stage: 'REPLACING_IMAGES', safetyDbPath: '/nonexistent.db', safetyImagesDir: '/none' }),
    );
    expect(() => recoverInterruptedRestore({ dataDir, dbFile, imagesDir })).toThrow(
      'safety database snapshot is missing',
    );
  });
});
