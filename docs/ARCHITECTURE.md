# POSHAK — System Architecture

## 1. Layer Separation

POSHAK follows a strict 4-layer desktop architecture:

1. **Renderer UI (`src/`)**: React 19 + TypeScript. Contains only presentation, local UI state, and form validation. Never accesses Node.js, the filesystem, or SQLite directly.
2. **Preload Bridge (`electron/preload.cjs`)**: Uses `contextBridge.exposeInMainWorld('poshak', ...)` to expose only explicit, whitelisted `ipcRenderer.invoke` methods.
3. **IPC & Validation Layer (`electron/ipc/`)**: Validates all incoming payloads using `zod`, delegates to services, and returns standardized `IpcResult<T>` envelopes (`{ ok: true, data } | { ok: false, error: { code, message } }`).
4. **Services & Data Access (`electron/services/`, `electron/db/` — Phase 1+)**: Encapsulates transactional business rules (FIFO costing, COGS capture, stock movements, ledgers, audit logs) using SQLite + Prisma ORM.

## 2. Offline Data Storage (`userData`)

All shop data is stored inside Electron's `app.getPath('userData')` directory, completely separate from the application installation folder:

- `data/poshak.db` — SQLite database
- `backups/` — Automatic & manual verified database backups
- `images/` — Local product design images
- `logs/` — Daily structured JSON logs (`poshak-YYYY-MM-DD.log`)

App updates and reinstalls replace binaries in the installation directory without touching `userData`.

## 3. Security Model

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`
- Single-instance lock (`app.requestSingleInstanceLock()`) prevents concurrent SQLite access from duplicate app launches
- Content Security Policy (CSP) blocks external origins in production
- `will-navigate` and `setWindowOpenHandler` block external navigation and popups
- All browser permissions are denied by default

## 4. Future Compatibility

- **Multi-user / Multi-branch (future)**: Every domain service sits behind IPC handlers in `electron/services/`, allowing user/branch context or sync metadata columns to be added cleanly in future migrations without rewriting UI screens.
- **Cloud Sync / Reporting (future)**: Audit logs and immutable financial/stock movement records provide an append-friendly foundation for future sync jobs.
