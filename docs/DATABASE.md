# POSHAK — Database Architecture (Phase 1)

## 1. Stack & Pinned Versions

- **Prisma CLI & Client:** `7.10.1` (`prisma`, `@prisma/client`)
- **SQLite Adapter:** `@prisma/adapter-better-sqlite3@7.10.1` + `better-sqlite3@13.2.0`
- **Configuration:** `prisma.config.ts` (Prisma 7 configuration) + `prisma/schema.prisma`

## 2. Runtime Database Location & PRAGMAs

The SQLite database lives at `<userData>/data/poshak.db`, separate from the application installation folder so NSIS upgrades never overwrite shop data.

On startup (`electron/db/client.cjs`), POSHAK configures:
- `PRAGMA journal_mode = WAL;`
- `PRAGMA synchronous = NORMAL;`
- `PRAGMA foreign_keys = ON;`
- `PRAGMA busy_timeout = 5000;`
- `PRAGMA integrity_check;`

## 3. Migration Compatibility (`_prisma_migrations`)

- Development migrations are created with `npx prisma migrate dev`.
- Production builds bundle `prisma/migrations/` via `extraResources`.
- `electron/db/migrator.cjs` uses Prisma's `_prisma_migrations` table and SHA-256 checksums, remaining 100% compatible with `prisma migrate status` and `prisma migrate deploy`.
- Checksum mismatches on already-applied migrations halt startup with `MIGRATION_CHECKSUM_MISMATCH`.
- For SQLite table-redefinition migrations containing `PRAGMA foreign_keys=OFF`, `migrator.cjs` disables `foreign_keys` prior to `BEGIN IMMEDIATE` and restores `foreign_keys = ON` in a `finally` block.
- Before applying pending migrations to an existing database, a verified online backup is created in `<userData>/backups/pre-migration-*.db`. If a migration fails, it rolls back and restores the backup automatically.
- **Remaining Limitation:** `INCOMPLETE_MIGRATION` (where a previous run crashed mid-migration leaving `finished_at = NULL`) halts startup cleanly without mutating data; automatic UI-driven recovery from `backups/` is scheduled for Phase 9.

## 4. AuditLog Immutability

- **Application-level:** No update or delete methods or IPC channels exist. `AuditLog` must remain strictly append-only.
- **Database-level:** SQLite `BEFORE UPDATE` and `BEFORE DELETE` triggers (`AuditLog_prevent_update`, `AuditLog_prevent_delete`) reject mutations at the SQLite engine level.
- **Trigger Preservation Rule:** If any future migration drops and recreates the `AuditLog` table (SQLite table-redefinition), the migration SQL **must** explicitly recreate `AuditLog_prevent_update` and `AuditLog_prevent_delete`. Prefer additive migrations on `AuditLog`.
- **Pagination:** Keyset pagination over `(createdAt DESC, id DESC)`.

## 5. Financial Storage (`BigInt` Paisa)

- `electron/utils/currency.cjs` converts PKR strings/numbers to `BigInt` paisa (`1 PKR = 100 paisa`) via string splitting (zero floating-point math).
- Over IPC and in JSON logs, `BigInt` values are serialized as canonical integer strings.

## 6. Windows x64 Native Packaging Notes

- `better-sqlite3`, `@prisma`, and `.prisma` are unpacked from `app.asar` via `asarUnpack` in `package.json`.
- When building the Windows `.exe` installer on Windows (or CI), `electron-builder` bundles the `win32-x64` native `better-sqlite3` binary.
