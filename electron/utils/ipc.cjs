const { AppError, ok, normalizeError } = require('./errors.cjs');

/**
 * Verifies that an IPC call originates from the trusted application window frame.
 *
 * @param {Electron.IpcMainInvokeEvent | { senderFrame?: { url?: string } }} event
 * @param {{ isPackaged: boolean, devServerUrl: string, prodEntryUrl: string }} config
 * @returns {boolean}
 */
function isTrustedSender(event, config) {
  const senderUrl = event?.senderFrame?.url;
  if (!senderUrl || typeof senderUrl !== 'string') {
    return false;
  }

  try {
    if (!config.isPackaged) {
      const senderOrigin = new URL(senderUrl).origin;
      const allowedOrigin = new URL(config.devServerUrl).origin;
      return senderOrigin === allowedOrigin;
    }

    const baseProdUrl = config.prodEntryUrl;
    return (
      senderUrl === baseProdUrl ||
      senderUrl.startsWith(`${baseProdUrl}#`) ||
      senderUrl.startsWith(`${baseProdUrl}?`)
    );
  } catch {
    return false;
  }
}

/**
 * Creates a centralized, Zod-validated, sender-verified, auth-enforced IPC registrar.
 * By default, every IPC channel requires an active authenticated session (requireAuth: true).
 *
 * @param {{
 *   ipcMain: Electron.IpcMain,
 *   logger: ReturnType<import('./logger.cjs').createLogger>,
 *   isPackaged: boolean,
 *   devServerUrl: string,
 *   prodEntryUrl: string,
 *   sessionStore?: ReturnType<import('../services/session.service.cjs').createSessionStore>,
 * }} deps
 */
function createIpcRegistrar(deps) {
  const { ipcMain, logger, isPackaged, devServerUrl, prodEntryUrl, sessionStore } = deps;

  /**
   * @template TInput, TOutput
   * @param {string} channel
   * @param {{ schema?: import('zod').ZodType<TInput>, requireAuth?: boolean }} options
   * @param {(input: TInput, event: Electron.IpcMainInvokeEvent) => Promise<TOutput> | TOutput} handler
   */
  function register(channel, options, handler) {
    const schema = options?.schema;
    const requireAuth = options?.requireAuth !== false;

    ipcMain.handle(channel, async (event, rawPayload) => {
      if (!isTrustedSender(event, { isPackaged, devServerUrl, prodEntryUrl })) {
        logger.warn('ipc:security', `Rejected untrusted IPC sender on ${channel}`, {
          senderUrl: event?.senderFrame?.url ?? 'unknown',
        });
        return normalizeError(new AppError('FORBIDDEN_SENDER', 'Untrusted IPC sender frame.'));
      }

      if (requireAuth && (!sessionStore || !sessionStore.isAuthorizedEvent(event))) {
        logger.warn('ipc:auth', `Rejected unauthenticated IPC call on ${channel}`);
        return normalizeError(new AppError('UNAUTHORIZED', 'Authentication required.'));
      }

      try {
        const validatedInput = schema ? schema.parse(rawPayload) : rawPayload;
        const result = await handler(validatedInput, event);
        return ok(result);
      } catch (error) {
        logger.error(`ipc:${channel}`, 'IPC handler failed', {
          message: error instanceof Error ? error.message : String(error),
        });
        return normalizeError(error);
      }
    });
  }

  return { register };
}

module.exports = {
  isTrustedSender,
  createIpcRegistrar,
};
