const { createIpcRegistrar } = require('../utils/ipc.cjs');
const { registerSystemIpc } = require('./system.ipc.cjs');
const { registerSettingsIpc } = require('./settings.ipc.cjs');
const { registerAuditIpc } = require('./audit.ipc.cjs');
const { registerAuthIpc } = require('./auth.ipc.cjs');
const { registerCatalogIpc } = require('./catalog.ipc.cjs');
const { registerDesignsIpc } = require('./designs.ipc.cjs');
const { registerVariantsIpc } = require('./variants.ipc.cjs');
const { registerBarcodesIpc } = require('./barcodes.ipc.cjs');
const { registerInventoryIpc } = require('./inventory.ipc.cjs');
const { registerSuppliersIpc } = require('./suppliers.ipc.cjs');
const { registerPurchasesIpc } = require('./purchases.ipc.cjs');
const { registerSalesIpc } = require('./sales.ipc.cjs');
const { registerReturnsIpc } = require('./returns.ipc.cjs');
const { registerCustomersIpc } = require('./customers.ipc.cjs');
const { registerCashIpc } = require('./cash.ipc.cjs');
const { registerExpensesIpc } = require('./expenses.ipc.cjs');
const { registerReportsIpc } = require('./reports.ipc.cjs');
const { registerBackupsIpc } = require('./backups.ipc.cjs');

/**
 * Registers all domain IPC handlers through the centralized secure registrar.
 *
 * @param {{
 *   ipcMain: Electron.IpcMain,
 *   app: Pick<Electron.App, 'getVersion' | 'isPackaged'>,
 *   appPaths: ReturnType<import('../utils/paths.cjs').resolveAppPaths>,
 *   logger: ReturnType<import('../utils/logger.cjs').createLogger>,
 *   sessionStore: ReturnType<import('../services/session.service.cjs').createSessionStore>,
 *   devServerUrl: string,
 *   prodEntryUrl: string,
 * }} ctx
 */
function registerAllIpc(ctx) {
  const { register } = createIpcRegistrar({
    ipcMain: ctx.ipcMain,
    logger: ctx.logger,
    isPackaged: ctx.app.isPackaged,
    devServerUrl: ctx.devServerUrl,
    prodEntryUrl: ctx.prodEntryUrl,
    sessionStore: ctx.sessionStore,
  });

  registerAuthIpc({
    registerIpc: register,
    sessionStore: ctx.sessionStore,
  });
  registerSystemIpc({
    registerIpc: register,
    app: ctx.app,
    appPaths: ctx.appPaths,
  });
  registerSettingsIpc({ registerIpc: register });
  registerAuditIpc({ registerIpc: register });
  registerCatalogIpc({ registerIpc: register });
  registerDesignsIpc({ registerIpc: register, appPaths: ctx.appPaths });
  registerVariantsIpc({ registerIpc: register });
  registerBarcodesIpc({ registerIpc: register });
  registerInventoryIpc({ registerIpc: register, sessionStore: ctx.sessionStore });
  registerSuppliersIpc({ registerIpc: register, sessionStore: ctx.sessionStore });
  registerPurchasesIpc({ registerIpc: register, sessionStore: ctx.sessionStore });
  registerSalesIpc({ registerIpc: register, sessionStore: ctx.sessionStore });
  registerReturnsIpc({ registerIpc: register, sessionStore: ctx.sessionStore });
  registerCustomersIpc({ registerIpc: register, sessionStore: ctx.sessionStore });
  registerCashIpc({ registerIpc: register, sessionStore: ctx.sessionStore });
  registerExpensesIpc({ registerIpc: register, sessionStore: ctx.sessionStore });
  registerReportsIpc({ registerIpc: register });
  registerBackupsIpc({
    registerIpc: register,
    app: ctx.app,
    appPaths: ctx.appPaths,
    migrationsDir: ctx.migrationsDir,
    logger: ctx.logger,
    sessionStore: ctx.sessionStore,
  });
}

module.exports = { registerAllIpc };
