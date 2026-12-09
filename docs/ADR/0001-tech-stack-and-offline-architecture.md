# ADR 0001: Technology Stack & Offline Desktop Architecture

- **Status:** Accepted
- **Date:** 2026-12-06

## Context

POSHAK is an offline-first Windows desktop POS and inventory management system for a ready-made suit shop in Pakistan. It must protect financial and stock data across app upgrades, prevent accidental corruption, and remain responsive with 10,000–50,000+ records.

## Decisions

1. **Keep Electron + React 19 + TypeScript + Vite 8**: Preserves the initialized stack with zero unnecessary rewrites.
2. **Relative Vite Base (`base: './'`)**: Required so production `file://` loading in packaged Electron resolves bundled assets reliably.
3. **Store All Mutable Data in `app.getPath('userData')`**: Ensures Windows NSIS upgrades or reinstalls never delete the SQLite database, product images, or backups.
4. **Single-Instance Lock**: Prevents two Electron processes from opening the same SQLite database simultaneously.
5. **Typed IPC Envelope (`IpcResult<T>`) + Zod Validation**: Centralizes error handling and ensures internal stack traces or filesystem details are never leaked to the renderer.
