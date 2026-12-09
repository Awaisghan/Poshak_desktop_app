const fs = require('fs');

/**
 * Registers system-level IPC handlers using the centralized secure IPC registrar.
 *
 * @param {{
 *   registerIpc: ReturnType<import('../utils/ipc.cjs').createIpcRegistrar>['register'],
 *   app: Pick<Electron.App, 'getVersion' | 'isPackaged'>,
 *   appPaths: ReturnType<import('../utils/paths.cjs').resolveAppPaths>,
 * }} ctx
 */
function registerSystemIpc(ctx) {
  const { registerIpc, app, appPaths } = ctx;

  registerIpc('poshak:system:get-info', {}, () => ({
    appName: 'POSHAK',
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
    userDataDir: appPaths.userDataDir,
    dataDir: appPaths.dataDir,
    backupsDir: appPaths.backupsDir,
    logsDir: appPaths.logsDir,
    imagesDir: appPaths.imagesDir,
    dbFile: appPaths.dbFile,
  }));

  registerIpc('poshak:system:health-check', {}, () => {
    const directories = {
      userData: fs.existsSync(appPaths.userDataDir),
      data: fs.existsSync(appPaths.dataDir),
      backups: fs.existsSync(appPaths.backupsDir),
      logs: fs.existsSync(appPaths.logsDir),
      images: fs.existsSync(appPaths.imagesDir),
    };

    const allDirectoriesReady = Object.values(directories).every(Boolean);

    return {
      status: allDirectoriesReady ? 'ready' : 'degraded',
      offlineMode: true,
      databaseInitialized: fs.existsSync(appPaths.dbFile),
      directories,
      checkedAt: new Date().toISOString(),
    };
  });
}

module.exports = { registerSystemIpc };
