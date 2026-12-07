# Test Coverage Matrix

This matrix tracks which currently implemented behaviors are covered by unit, integration, and Playwright tests.

| Capability                                                                                           | Unit / Component | Integration                                              | Playwright |
| ---------------------------------------------------------------------------------------------------- | ---------------- | -------------------------------------------------------- | ---------- |
| Connection store persistence and favourites                                                          | Yes              | No                                                       | Indirect   |
| Connection form parsing, validation, and certificate/key file picking                                | Yes              | No                                                       | Indirect   |
| Settings persistence and theme state                                                                 | Yes              | No                                                       | Yes        |
| Workspace tab state and schema caching                                                               | Yes              | No                                                       | Indirect   |
| Preload API contract, including connection file dialog, roles, backup                                | Yes              | No                                                       | Indirect   |
| IPC handler registration, payload validation, sender checks (connection, settings, table data)       | Yes              | No                                                       | Indirect   |
| Query read-only guards and pagination helpers                                                        | Yes              | Yes, via PGlite and PostgreSQL                           | Yes        |
| Export SQL and CSV formatting helpers                                                                | Yes              | No                                                       | Yes        |
| Table row loading                                                                                    | No               | Yes, via PGlite and PostgreSQL                           | Yes        |
| Pagination controls (range, page count, page size, disabled states)                                  | Yes              | No                                                       | Indirect   |
| Data-tab query DSL (parse, bind, compile, toolbar, export, delete)                                   | Yes              | Yes, via PGlite and PostgreSQL                           | Yes        |
| Cell edit (text, json, postgis)                                                                      | Yes              | Yes, via PGlite (postgis gated on PostgreSQL)            | Yes        |
| Row edit dialog (multi-field atomic save, per-field revert, Undo, failed save keeps drafts)          | Yes              | Yes, via PGlite and PostgreSQL                           | Yes        |
| Editing tables without a primary key (row location: ctid + content hash, stale-row refusal)          | Yes              | Yes, via PGlite and PostgreSQL                           | No         |
| Enum metadata and dropdown editing                                                                   | Yes              | Yes, via PGlite and PostgreSQL                           | Indirect   |
| Read-only-mode gate (no edit affordance in DOM)                                                      | Yes              | Yes                                                      | Yes        |
| Data grid scrolling (one scroll box, sticky header and gutter)                                       | No               | No                                                       | Yes        |
| Structure, index, and constraint metadata                                                            | No               | Yes, via PGlite and PostgreSQL                           | Partial    |
| Schema tree (tables, views, estimated row counts and sizes)                                          | No               | Yes, via PGlite and PostgreSQL                           | Indirect   |
| Connection-to-schema navigation flow                                                                 | No               | No                                                       | Yes        |
| Ctrl+R in editors does not reload the window                                                         | No               | No                                                       | Yes        |
| ER diagram (catalog snapshot, layout, culling, find, select, drag)                                   | Yes              | Yes, via PGlite and PostgreSQL                           | Yes        |
| Export and import progress throttling                                                                | Yes              | No                                                       | Indirect   |
| Import (streamed CSV/JSON, chunk boundaries, exact numbers, typed values, atomic batches)            | Yes              | Yes, via PGlite and PostgreSQL                           | Yes        |
| Query tab execution, result paging, and grid/card view switching                                     | Yes              | Yes                                                      | Yes        |
| Export flow (relation, raw SQL read-only, COPY dump, partial-file cleanup)                           | No               | Yes, via PGlite and PostgreSQL                           | Yes        |
| Role DDL (SCRAM passwords, atomicity, read-only gate, trigger toggle, access-level and table grants) | Yes              | Yes, via PGlite; sign-in and access levels on PostgreSQL | Yes        |
| Backup/restore guards (paths, conninfo, SSL env, production confirm, run locks, cancel, exit codes)  | Yes              | Yes, pg_dump/pg_restore round trip on PostgreSQL         | No         |
| Users view, triggers pane, backup/restore tabs, sidebar roles summary                                | Yes              | No                                                       | Partial    |
| `.env` paste parsing                                                                                 | Yes              | No                                                       | No         |
| Query timeout setting (validation, default, Data and Query tab enforcement, 0 = no limit)            | Yes              | Yes, via PostgreSQL                                      | No         |
| Dropped-connection resilience (pool/client error listeners, broken clients discarded)                | Yes              | Yes, via PostgreSQL                                      | No         |
| SSH tunnel (host key trust, sign-in, forwarding, reconnect, form fields)                             | Yes              | Yes, via PGlite; pg_dump and dedicated clients on PostgreSQL | No         |

## Current Gaps

Still targeted for expansion:

- Playwright coverage for row insert, row delete, and keyboard tab shortcuts
- Playwright coverage for an SSH-tunnelled connection (the native host key dialog cannot be driven from Playwright; the tunnel is covered by unit and integration tests against an in-process SSH server)
- Playwright coverage for the backup and restore tabs (the `pg_dump`/`pg_restore` round trip is covered by the PostgreSQL integration suite)
