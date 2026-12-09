# POSHAK — Setup & Build Guide

## Prerequisites

- Node.js 24+
- npm

## Development

```bash
npm install
npm run dev
```

This starts Vite on `http://127.0.0.1:5173` and launches the Electron desktop window.

## Quality Checks

```bash
npm run lint       # ESLint checks
npm run build      # TypeScript check (tsc -b) + Vite production bundle
npm run test:run   # Vitest unit & integration tests
```

## Windows Installer Build

Before building the final Windows release installer, place the official POSHAK application icon at:

- `build/icon.ico` (256x256 multi-size `.ico` recommended)

And configure `"icon": "build/icon.ico"` under `build.win` in `package.json`.

```bash
npm run dist:win
```

Outputs the Windows NSIS `.exe` installer to `release/`.
