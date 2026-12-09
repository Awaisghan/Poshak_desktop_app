import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { createLogger, pruneOldLogs } = require('../../electron/utils/logger.cjs');

describe('electron/utils/logger', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('writes structured JSON log lines to daily log file', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-logger-'));
    tempDirs.push(tmpDir);

    const logger = createLogger(tmpDir, false);
    logger.info('startup', 'App started', { version: '0.1.0' });
    logger.warn('security', 'Blocked popup', { url: 'https://example.com' });

    const today = new Date().toISOString().slice(0, 10);
    const logPath = path.join(tmpDir, `poshak-${today}.log`);
    expect(fs.existsSync(logPath)).toBe(true);

    const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);

    const first = JSON.parse(lines[0]);
    expect(first.level).toBe('INFO');
    expect(first.scope).toBe('startup');
    expect(first.message).toBe('App started');
    expect(first.meta).toEqual({ version: '0.1.0' });
    expect(typeof first.timestamp).toBe('string');
  });

  it('handles write failures gracefully without throwing', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-logger-fail-'));
    tempDirs.push(tmpDir);

    // Point logsDir to a regular file instead of a directory to force appendFileSync failure
    const fileAsDir = path.join(tmpDir, 'not-a-dir');
    fs.writeFileSync(fileAsDir, 'occupied', 'utf8');

    const logger = createLogger(fileAsDir, false);
    expect(() => logger.info('test', 'Should not throw')).not.toThrow();
  });

  it('prunes logs older than 30 days while keeping recent and current logs', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-logger-prune-'));
    tempDirs.push(tmpDir);

    const now = new Date('2026-12-07T10:00:00.000Z');
    const todayFile = 'poshak-2026-12-07.log';
    const recentFile = 'poshak-2026-11-20.log'; // 17 days old
    const expiredFile = 'poshak-2026-10-01.log'; // >30 days old
    const unrelatedFile = 'notes.txt';

    for (const name of [todayFile, recentFile, expiredFile, unrelatedFile]) {
      fs.writeFileSync(path.join(tmpDir, name), 'sample\n', 'utf8');
    }

    const deleted = pruneOldLogs(tmpDir, 30, now);

    expect(deleted).toEqual([expiredFile]);
    expect(fs.existsSync(path.join(tmpDir, expiredFile))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, todayFile))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, recentFile))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, unrelatedFile))).toBe(true);
  });
});
