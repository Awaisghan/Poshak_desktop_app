/**
 * Creates an in-memory, window/frame-bound session store.
 * Sessions are never persisted to SQLite or localStorage so application
 * restarts always require fresh authentication.
 */
function createSessionStore() {
  /** @type {{ accountId: string, email: string, webContentsId: number | null, frameRoutingId: number | null, loggedInAt: string } | null} */
  let activeSession = null;

  /**
   * Starts a session bound to the invoking Electron webContents and main frame.
   *
   * @param {{ accountId: string, email: string, event?: { sender?: { id?: number }, senderFrame?: { routingId?: number, parent?: unknown } } }} params
   */
  function startSession(params) {
    const webContentsId = typeof params.event?.sender?.id === 'number' ? params.event.sender.id : null;
    const frameRoutingId =
      typeof params.event?.senderFrame?.routingId === 'number'
        ? params.event.senderFrame.routingId
        : null;

    activeSession = {
      accountId: params.accountId,
      email: params.email,
      webContentsId,
      frameRoutingId,
      loggedInAt: new Date().toISOString(),
    };
  }

  /**
   * Safely updates the bound main-frame routingId after a trusted same-window
   * reload (Ctrl+R / Cmd+R), invalidating the previous frame's routingId.
   *
   * @param {{ webContentsId: number, frameRoutingId: number }} params
   * @returns {boolean}
   */
  function rebindMainFrame(params) {
    if (!activeSession) return false;
    if (
      typeof params.webContentsId !== 'number' ||
      typeof params.frameRoutingId !== 'number'
    ) {
      return false;
    }
    if (activeSession.webContentsId !== params.webContentsId) {
      return false;
    }

    activeSession = {
      ...activeSession,
      frameRoutingId: params.frameRoutingId,
    };
    return true;
  }

  /**
   * Checks whether an IPC event belongs to the currently authenticated session
   * and matches its bound webContents and main frame.
   *
   * @param {{ sender?: { id?: number }, senderFrame?: { routingId?: number, parent?: unknown } } | undefined} event
   * @returns {boolean}
   */
  function isAuthorizedEvent(event) {
    if (!activeSession) return false;
    if (event?.senderFrame?.parent) {
      return false;
    }
    if (
      activeSession.webContentsId !== null &&
      event?.sender?.id !== activeSession.webContentsId
    ) {
      return false;
    }
    if (
      activeSession.frameRoutingId !== null &&
      event?.senderFrame?.routingId !== activeSession.frameRoutingId
    ) {
      return false;
    }
    return true;
  }

  function getSession() {
    if (!activeSession) return null;
    return {
      accountId: activeSession.accountId,
      email: activeSession.email,
      loggedInAt: activeSession.loggedInAt,
    };
  }

  function invalidateSession() {
    activeSession = null;
  }

  /**
   * Invalidates the session if the bound webContents/window was destroyed or navigated untrusted.
   *
   * @param {number} webContentsId
   */
  function invalidateForWebContents(webContentsId) {
    if (activeSession && activeSession.webContentsId === webContentsId) {
      activeSession = null;
    }
  }

  return {
    startSession,
    rebindMainFrame,
    isAuthorizedEvent,
    getSession,
    invalidateSession,
    invalidateForWebContents,
  };
}

const sessionStore = createSessionStore();

module.exports = {
  createSessionStore,
  sessionStore,
};
