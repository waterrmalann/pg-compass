# ADR: Connection Management Architecture

## Title

Type-safe IPC connection management with electron-store persistence

## Status

Accepted

## Decision

Connection management is implemented using a layered architecture across Electron's process boundaries:

1. **Shared types** in `src/shared/types/` — used by all three processes (main, preload, renderer).
2. **electron-store** (v12) for JSON persistence of connections on disk.
3. **ipcMain.handle / ipcRenderer.invoke** pattern for all CRUD operations, with main-frame origin validation on every handler.
4. **contextBridge** to expose a typed `connectionApi` to the renderer.
5. **React context** (`ConnectionProvider`) to manage state and provide hooks.
6. **pg (node-postgres)** imported only in main process for test connections.
7. **Main-process file dialogs** for connection certificate/key selection, exposed through typed IPC rather than renderer filesystem access.

## Rationale

- **electron-store is bundled** into the CommonJS main bundle (it is not in `rollupOptions.external`, and the packaged app does not install it). v9+ is ESM-only; bundling avoids relying on runtime `require()` of an ES module from the asar. It was pinned to v8 until v12 (amended): file names and the `userData` location are unchanged, so existing stores load as before.
- **IPC result type** `{ success, data?, error? }` used across all handlers to preserve error context (Electron only serializes `Error.message`).
- **pg externalised** in `vite.main.config.ts` because node-postgres uses native bindings and circular dependency patterns that don't bundle with Vite/Rollup.
- **Sonner** chosen for toast notifications — lightweight, composable, dark-mode compatible with shadcn.

## Consequences

- All connection operations go through IPC — renderer has zero direct Node.js access.
- SSL certificate/key paths are persisted as paths, then read in the main process before constructing `pg` clients because node-postgres expects the file contents. CA certificates may also be stored as explicit inline material for provider-supplied values such as base64 `POSTGRES_SSL_CA`.
- Connection URIs and password-bearing fields are encrypted with Electron `safeStorage` when a secure OS backend is available. On systems without one (including Linux's `basic_text` backend), new values remain plaintext so connections still work; encrypted records fail closed until secure storage is available again.
- SSH tunnels are covered by `SSH_TUNNEL_ADR.md`. Between 2026-12-07 and that record, the SSH section was hidden from the form because nothing used it.
