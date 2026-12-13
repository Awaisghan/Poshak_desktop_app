const { app, BrowserWindow, dialog, ipcMain, session } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const { resolveAppPaths, ensureAppDirectories } = require('./utils/paths.cjs');
const { createLogger } = require('./utils/logger.cjs');
const { registerAllIpc } = require('./ipc/index.cjs');
const { initDatabase, closeDatabase } = require('./db/client.cjs');
const { seedDefaultSettings } = require('./db/seed.cjs');
const { recoverInterruptedRestore } = require('./db/backup.cjs');
const { sessionStore } = require('./services/session.service.cjs');

const DEV_SERVER_URL = 'http://127.0.0.1:5173';
const PROD_ENTRY_FILE = path.join(__dirname, '../dist/index.html');
const PROD_ENTRY_URL = pathToFileURL(PROD_ENTRY_FILE).href;

/** @type {BrowserWindow | null} */
let mainWindow = null;

/** @type {ReturnType<typeof createLogger> | null} */
let activeLogger = null;

function resolveMigrationsDir() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'prisma', 'migrations');
  }
  return path.join(__dirname, '../prisma/migrations');
}

function logFatal(scope, message, meta) {
  if (activeLogger) {
    activeLogger.error(scope, message, meta);
  } else {
    console.error(`[FATAL] [${scope}] ${message}`, meta ?? '');
  }
}

// Register global exception handlers early before app initialization
process.on('uncaughtException', (err) => {
  logFatal('process', 'Uncaught exception', {
    message: err.message,
    stack: err.stack,
  });
});

process.on('unhandledRejection', (reason) => {
  logFatal('process', 'Unhandled rejection', {
    reason: reason instanceof Error ? reason.message : String(reason),
  });
});

// Prevent multiple instances from opening concurrent SQLite connections
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

function buildContentSecurityPolicy(isPackaged) {
  if (isPackaged) {
    return [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
    ].join('; ');
  }

  return [
    "default-src 'self' http://127.0.0.1:5173",
    "script-src 'self' 'unsafe-inline' http://127.0.0.1:5173",
    "style-src 'self' 'unsafe-inline' http://127.0.0.1:5173",
    "img-src 'self' data: blob: http://127.0.0.1:5173",
    "font-src 'self' data: http://127.0.0.1:5173",
    "connect-src 'self' http://127.0.0.1:5173 ws://127.0.0.1:5173",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function isAllowedDevNavigation(targetUrl) {
  try {
    return new URL(targetUrl).origin === new URL(DEV_SERVER_URL).origin;
  } catch {
    return false;
  }
}

function configureSecurity(logger) {
  const defaultSession = session.defaultSession;

  defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    logger.warn('security', 'Denied permission request', { permission });
    callback(false);
  });

  const csp = buildContentSecurityPolicy(app.isPackaged);
  defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    });
  });
}

function createWindow(logger) {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    title: 'POSHAK — Shop Management',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    backgroundColor: '#f8fafc',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  const webContentsId = win.webContents.id;

  win.webContents.setWindowOpenHandler(({ url }) => {
    logger.warn('security', 'Blocked window.open attempt', { url });
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (app.isPackaged || !isAllowedDevNavigation(targetUrl)) {
      logger.warn('security', 'Blocked navigation attempt', { targetUrl });
      sessionStore.invalidateForWebContents(webContentsId);
      event.preventDefault();
    }
  });

  win.webContents.on('did-start-navigation', (_event, targetUrl, _isInPlace, isMainFrame) => {
    if (!isMainFrame) return;
    const isExpectedProd = app.isPackaged && targetUrl.startsWith(PROD_ENTRY_URL);
    const isExpectedDev = !app.isPackaged && isAllowedDevNavigation(targetUrl);
    if (!isExpectedProd && !isExpectedDev) {
      sessionStore.invalidateForWebContents(webContentsId);
    }
  });

  // Rebind session to the new main frame on trusted same-window reload (Ctrl+R / Cmd+R),
  // invalidating the old frame routingId so stale frames cannot reuse the session.
  win.webContents.on('did-navigate', (_event, targetUrl) => {
    const isExpectedProd = app.isPackaged && targetUrl.startsWith(PROD_ENTRY_URL);
    const isExpectedDev = !app.isPackaged && isAllowedDevNavigation(targetUrl);
    if (isExpectedProd || isExpectedDev) {
      const nextRoutingId = win.webContents.mainFrame?.routingId;
      if (typeof nextRoutingId === 'number') {
        sessionStore.rebindMainFrame({ webContentsId, frameRoutingId: nextRoutingId });
      }
    } else {
      sessionStore.invalidateForWebContents(webContentsId);
    }
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  win.on('closed', () => {
    sessionStore.invalidateForWebContents(webContentsId);
    mainWindow = null;
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    logger.error('renderer', 'Renderer process terminated unexpectedly', {
      reason: details.reason,
      exitCode: details.exitCode,
    });
    sessionStore.invalidateForWebContents(webContentsId);
  });

  if (app.isPackaged) {
    win.loadFile(PROD_ENTRY_FILE);
  } else {
    win.loadURL(DEV_SERVER_URL);
  }

  mainWindow = win;
  return win;
}

if (gotSingleInstanceLock) {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      const appPaths = resolveAppPaths(app.getPath('userData'));
      ensureAppDirectories(appPaths);

      const logger = createLogger(appPaths.logsDir, !app.isPackaged);
      activeLogger = logger;

      logger.info('startup', 'POSHAK main process starting', {
        version: app.getVersion(),
        isPackaged: app.isPackaged,
        userDataDir: appPaths.userDataDir,
      });

      recoverInterruptedRestore({
        dataDir: appPaths.dataDir,
        dbFile: appPaths.dbFile,
        imagesDir: appPaths.imagesDir,
        logger,
      });

      const { prisma } = await initDatabase({
        dbFile: appPaths.dbFile,
        migrationsDir: resolveMigrationsDir(),
        backupsDir: appPaths.backupsDir,
        appVersion: app.getVersion(),
        logger,
      });
      await seedDefaultSettings(prisma);

      configureSecurity(logger);
      registerAllIpc({
        ipcMain,
        app,
        appPaths,
        migrationsDir: resolveMigrationsDir(),
        logger,
        sessionStore,
        devServerUrl: DEV_SERVER_URL,
        prodEntryUrl: PROD_ENTRY_URL,
      });
      createWindow(logger);

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          createWindow(logger);
        }
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logFatal('startup', 'Critical startup initialization failed', { message });
      await closeDatabase();
      dialog.showErrorBox(
        'POSHAK Startup Error',
        `POSHAK could not initialize its offline database and must close.\n\nDetails: ${message}`,
      );
      app.exit(1);
    }
  });

  let isQuitting = false;
  app.on('before-quit', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    isQuitting = true;
    sessionStore.invalidateSession();
    closeDatabase().finally(() => {
      app.quit();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
