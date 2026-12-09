import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const require = createRequire(import.meta.url);
const { isTrustedSender, createIpcRegistrar } = require('../../electron/utils/ipc.cjs');
const { registerSystemIpc } = require('../../electron/ipc/system.ipc.cjs');
const { resolveAppPaths, ensureAppDirectories } = require('../../electron/utils/paths.cjs');
const { createSessionStore } = require('../../electron/services/session.service.cjs');

function createMockIpcMain() {
  const handlers = new Map<string, (event: unknown, payload?: unknown) => Promise<unknown>>();
  return {
    handle: vi.fn((channel: string, fn: (event: unknown, payload?: unknown) => Promise<unknown>) => {
      handlers.set(channel, fn);
    }),
    invoke: async (channel: string, event: unknown, payload?: unknown) => {
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`No handler registered for ${channel}`);
      return fn(event, payload);
    },
  };
}

function createMockLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

describe('electron/utils/ipc', () => {
  const devConfig = {
    isPackaged: false,
    devServerUrl: 'http://127.0.0.1:5173',
    prodEntryUrl: 'file:///app/dist/index.html',
  };

  const prodConfig = {
    isPackaged: true,
    devServerUrl: 'http://127.0.0.1:5173',
    prodEntryUrl: 'file:///app/dist/index.html',
  };

  it('validates sender frame URLs in dev and production', () => {
    expect(isTrustedSender({ senderFrame: { url: 'http://127.0.0.1:5173/' } }, devConfig)).toBe(true);
    expect(isTrustedSender({ senderFrame: { url: 'https://evil.example.com/' } }, devConfig)).toBe(false);

    expect(isTrustedSender({ senderFrame: { url: 'file:///app/dist/index.html' } }, prodConfig)).toBe(true);
    expect(isTrustedSender({ senderFrame: { url: 'file:///app/dist/index.html#/pos' } }, prodConfig)).toBe(true);
    expect(isTrustedSender({ senderFrame: { url: 'file:///etc/passwd' } }, prodConfig)).toBe(false);
    expect(isTrustedSender({}, prodConfig)).toBe(false);
  });

  it('rejects unauthenticated callers by default and validates Zod schemas when authenticated', async () => {
    const ipcMain = createMockIpcMain();
    const logger = createMockLogger();
    const sessionStore = createSessionStore();

    const { register } = createIpcRegistrar({
      ipcMain,
      logger,
      sessionStore,
      ...devConfig,
    });

    register(
      'poshak:test:echo',
      { schema: z.object({ qty: z.number().int().positive() }) },
      (input: { qty: number }) => ({ doubled: input.qty * 2 }),
    );

    const trustedEvent = { sender: { id: 1 }, senderFrame: { url: 'http://127.0.0.1:5173', routingId: 2 } };

    // Unauthenticated request must be rejected with UNAUTHORIZED
    const unauthRes = await ipcMain.invoke('poshak:test:echo', trustedEvent, { qty: 2 });
    expect(unauthRes).toEqual({
      ok: false,
      error: { code: 'UNAUTHORIZED', message: 'Authentication required.' },
    });

    // Authenticate bound to trustedEvent
    sessionStore.startSession({ accountId: 'acc-1', email: 'owner@poshak.pk', event: trustedEvent });

    const untrustedRes = await ipcMain.invoke(
      'poshak:test:echo',
      { senderFrame: { url: 'https://untrusted.local' } },
      { qty: 2 },
    );
    expect(untrustedRes).toEqual({
      ok: false,
      error: { code: 'FORBIDDEN_SENDER', message: 'Untrusted IPC sender frame.' },
    });

    const invalidRes = await ipcMain.invoke('poshak:test:echo', trustedEvent, { qty: -5 });
    expect(invalidRes).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_ERROR' },
    });

    const validRes = await ipcMain.invoke('poshak:test:echo', trustedEvent, { qty: 4 });
    expect(validRes).toEqual({ ok: true, data: { doubled: 8 } });
  });

  it('rebinds trusted main frame on same-window reload, blocks old frame & subframes, and invalidates on untrusted navigation/close', async () => {
    const ipcMain = createMockIpcMain();
    const logger = createMockLogger();
    const sessionStore = createSessionStore();

    const { register } = createIpcRegistrar({
      ipcMain,
      logger,
      sessionStore,
      ...devConfig,
    });

    register('poshak:test:protected', {}, () => ({ secret: 'ok' }));

    const oldFrameEvent = {
      sender: { id: 10 },
      senderFrame: { url: 'http://127.0.0.1:5173/', routingId: 4 },
    };
    sessionStore.startSession({ accountId: 'acc-1', email: 'owner@poshak.pk', event: oldFrameEvent });

    // Simulate Ctrl+R reload in the same webContents (id=10) producing a new main frame (routingId=9)
    expect(sessionStore.rebindMainFrame({ webContentsId: 99, frameRoutingId: 9 })).toBe(false);
    expect(sessionStore.rebindMainFrame({ webContentsId: 10, frameRoutingId: 9 })).toBe(true);

    const newFrameEvent = {
      sender: { id: 10 },
      senderFrame: { url: 'http://127.0.0.1:5173/', routingId: 9 },
    };
    const subFrameEvent = {
      sender: { id: 10 },
      senderFrame: { url: 'http://127.0.0.1:5173/', routingId: 9, parent: {} },
    };

    // New trusted main frame succeeds
    expect(await ipcMain.invoke('poshak:test:protected', newFrameEvent)).toEqual({
      ok: true,
      data: { secret: 'ok' },
    });

    // Old frame (routingId=4) and subframes are rejected
    expect(await ipcMain.invoke('poshak:test:protected', oldFrameEvent)).toMatchObject({
      ok: false,
      error: { code: 'UNAUTHORIZED' },
    });
    expect(await ipcMain.invoke('poshak:test:protected', subFrameEvent)).toMatchObject({
      ok: false,
      error: { code: 'UNAUTHORIZED' },
    });

    // Untrusted navigation or window destruction invalidates session
    sessionStore.invalidateForWebContents(10);
    expect(await ipcMain.invoke('poshak:test:protected', newFrameEvent)).toMatchObject({
      ok: false,
      error: { code: 'UNAUTHORIZED' },
    });
  });
});

describe('electron/ipc/system.ipc', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('serves system info and health-check envelopes only when authenticated', async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'poshak-sys-ipc-'));
    tempDirs.push(tmpBase);

    const appPaths = resolveAppPaths(tmpBase);
    ensureAppDirectories(appPaths);

    const ipcMain = createMockIpcMain();
    const logger = createMockLogger();
    const sessionStore = createSessionStore();
    const { register } = createIpcRegistrar({
      ipcMain,
      logger,
      sessionStore,
      isPackaged: false,
      devServerUrl: 'http://127.0.0.1:5173',
      prodEntryUrl: 'file:///app/dist/index.html',
    });

    registerSystemIpc({
      registerIpc: register,
      app: { getVersion: () => '0.1.0', isPackaged: false },
      appPaths,
    });

    const trustedEvent = { sender: { id: 5 }, senderFrame: { url: 'http://127.0.0.1:5173', routingId: 9 } };

    // Blocked before login
    const unauthHealth = await ipcMain.invoke('poshak:system:health-check', trustedEvent);
    expect(unauthHealth).toEqual({
      ok: false,
      error: { code: 'UNAUTHORIZED', message: 'Authentication required.' },
    });

    sessionStore.startSession({ accountId: 'acc-1', email: 'owner@poshak.pk', event: trustedEvent });

    const infoRes = (await ipcMain.invoke('poshak:system:get-info', trustedEvent)) as {
      ok: boolean;
      data: { appName: string; version: string; dbFile: string };
    };
    expect(infoRes.ok).toBe(true);
    expect(infoRes.data.appName).toBe('POSHAK');
    expect(infoRes.data.version).toBe('0.1.0');
    expect(infoRes.data.dbFile).toBe(appPaths.dbFile);

    const healthRes = (await ipcMain.invoke('poshak:system:health-check', trustedEvent)) as {
      ok: boolean;
      data: { status: string; offlineMode: boolean; databaseInitialized: boolean };
    };
    expect(healthRes.ok).toBe(true);
    expect(healthRes.data.status).toBe('ready');
    expect(healthRes.data.offlineMode).toBe(true);
    expect(healthRes.data.databaseInitialized).toBe(false);
  });
});
