# POSHAK — Security & Offline Authentication Model (Phase 1C)

## 1. Local Authentication Architecture

- **Offline-Only:** All authentication runs in Electron's main process against SQLite (`OwnerAccount` table). No internet connection is required.
- **Password Hashing:** Passwords are hashed using `bcryptjs` (cost factor `12`). Plaintext passwords are never persisted or logged.
- **Password Policy:** Minimum 12 characters, maximum 72 UTF-8 bytes (matching bcrypt's input limit), requiring uppercase, lowercase, and at least one number or special character.
- **Email Normalization:** Emails are trimmed and lowercased before storage and lookup.

## 2. Session & IPC Authorization

- **In-Memory Only:** Active sessions live exclusively in Electron main-process memory (`electron/services/session.service.cjs`). Nothing is written to `localStorage` or SQLite, so restarting the app always requires logging in again.
- **Window/Frame Binding:** Sessions are bound to the invoking `webContents.id` and `senderFrame.routingId` and invalidated on logout, password change, unexpected navigation, window close, and app shutdown.
- **Default-Protected IPC:** `createIpcRegistrar` enforces `requireAuth: true` by default on all IPC channels. Only `poshak:auth:get-status`, `poshak:auth:setup-owner`, and `poshak:auth:login` are public.

## 3. Brute-Force Protection & Audit Trail

- Failed login attempts and `lockedUntil` timestamps are persisted in SQLite so restarting the app does not bypass progressive lockouts (15s after 3 failures, 60s after 5, 5m after 8+).
- `OWNER_SETUP_COMPLETED`, `LOGIN_SUCCEEDED`, `LOGIN_FAILED`, `LOGOUT`, and `PASSWORD_CHANGED` are recorded in `AuditLog` without passwords, hashes, or session metadata.

## 4. Security Limitations of Offline Authentication

Local offline authentication protects the POSHAK UI and IPC layer from unauthorized use at the shop counter. However, because `poshak.db` is an unencrypted SQLite file in `userData`, an attacker with full physical or OS administrator access to the Windows machine could inspect or copy the database file directly. For full at-rest protection, enable Windows BitLocker drive encryption on the shop PC.
