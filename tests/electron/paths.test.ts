import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const {
  resolveAppPaths,
  ensureAppDirectories,
  resolveSafeChildPath,
} = require('../../electron/utils/paths.cjs');

describe('electron/utils/paths', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('resolves all POSHAK data directories inside userDataDir', () => {
    const base = path.join(os.tmpdir(), 'poshak-test-user-data');
    const paths = resolveAppPaths(base);

    expect(paths.userDataDir).toBe(path.resolve(base));
    expect(paths.dataDir).toBe(path.join(path.resolve(base), 'data'));
    expect(paths.backupsDir).toBe(path.join(path.resolve(base), 'backups'));
    expect(paths.logsDir).toBe(path.join(path.resolve(base), 'logs'));
    expect(paths.imagesDir).toBe(path.join(path.resolve(base), 'images'));
    expect(paths.dbFile).toBe(path.join(path.resolve(base), 'data', 'poshak.db'));
  });

  it('creates all required runtime directories', () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-paths-'));
    tempDirs.push(tmpBase);

    const paths = resolveAppPaths(tmpBase);
    ensureAppDirectories(paths);

    expect(fs.existsSync(paths.dataDir)).toBe(true);
    expect(fs.existsSync(paths.backupsDir)).toBe(true);
    expect(fs.existsSync(paths.logsDir)).toBe(true);
    expect(fs.existsSync(paths.imagesDir)).toBe(true);
  });

  it('prevents directory traversal via resolveSafeChildPath', () => {
    const base = path.join(os.tmpdir(), 'poshak-safe-base');
    const valid = resolveSafeChildPath(base, 'suit-001.png');
    expect(valid).toBe(path.join(path.resolve(base), 'suit-001.png'));

    expect(() => resolveSafeChildPath(base, '../outside.db')).toThrow(
      'Path traversal detected',
    );
  });
});
