# Testing

PG Compass uses a desktop-focused test pyramid for `apps/desktop`.

## Suites

- `pnpm test:unit`
  Runs fast Vitest coverage for renderer helpers, hooks, preload contracts, and store logic.
- `pnpm test:integration`
  Runs the fast Vitest integration suite against PGlite through its PostgreSQL socket server.
- `pnpm test:integration:postgres`
  Runs the authoritative Vitest integration suite against a real PostgreSQL server provided via env vars.
- `pnpm test:e2e`
  Packages the Electron app and runs Playwright against the real desktop shell.
- `pnpm test`
  Runs unit and integration suites together.
- `pnpm test:coverage`
  Runs Vitest with coverage reporting.
- `pnpm test:watch`
  Runs Vitest in watch mode.

All commands are intended to be run from the repository root.

## Database Fixtures

Database-backed tests use a seeded PostgreSQL dataset with:
- `app.users`
- `app.orders`
- JSONB fields
- indexes
- constraints
- a view
- enough rows to exercise pagination

### Fast Integration: PGlite

`pnpm test:integration` uses:
- `@electric-sql/pglite`
- `@electric-sql/pglite-socket`
- `@electric-sql/pglite-pgvector` (pgvector)
- the same seeded SQL fixture used by the real PostgreSQL suite

This is the default integration path because it is fast and requires no external database installation.

The Vitest setup files point `PG_COMPASS_STORE_DIR` at a temporary directory before any test file loads, so the main-process stores never write to the real user profile.

### Authoritative Integration: Real PostgreSQL

`pnpm test:integration:postgres` requires one of the following:

Recommended:

```bash
PG_COMPASS_TEST_ADMIN_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres
```

Fallback:

```bash
PG_COMPASS_TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/pg_compass_test
```

Behavior:
- `PG_COMPASS_TEST_ADMIN_DATABASE_URL` creates and drops a disposable database per run.
- `PG_COMPASS_TEST_DATABASE_URL` reuses a fixed database and reseeds the `app` schema each run.

Recommendation:
- use `pnpm test:integration` during local TDD loops
- use `pnpm test:integration:postgres` for authoritative verification and CI

### Integration Test Layout

Both suites run the same tests from `tests/integration/table-data.suite.ts`. That runner seeds one database per run and calls a `register*Tests(ctx)` function per area, in a fixed order. The areas live in `tests/integration/suites/` (rows, metadata, diagram, updates, deletes, raw SQL, query DSL, foreign keys, inserts, import, export, roles, backup, connection resilience and query timeout). `suites/context.ts` holds the shared context (connection values are getters, set in `beforeAll`), constants and fixtures.

The backup area runs a real `pg_dump`/`pg_restore` round trip through the backup IPC handlers. It runs only on PostgreSQL with `PG_COMPASS_TEST_ADMIN_DATABASE_URL` set (it creates the restore target), and finds the tools on `PATH` or in the usual install folders, like the app finds `psql`. Otherwise it is skipped with the reason in its title.

Add a new integration test to the matching area file. For a new area, add a file under `suites/` and register it in the runner. Areas share database state and run in order, so a test that changes shared tables must restore them.

## Electron E2E

`pnpm --filter @pg-compass/desktop test:e2e` needs `PG_COMPASS_TEST_ADMIN_DATABASE_URL` (or `PG_COMPASS_TEST_DATABASE_URL`) in the environment, for example loaded from the repo `.env`. Without it, the database-backed specs skip.

Global setup seeds a database, writes a temporary store, and runs `electron-forge package`, which builds both `out/` and `.vite/build/`.

The packaged binary ships with the `EnableNodeCliInspectArguments` fuse disabled. Playwright's `_electron.launch()` needs the inspector, so it cannot attach to that binary. Specs therefore launch differently:
- `smoke.e2e.spec.ts` spawns the packaged, fused binary directly and only checks that it starts.
- Every other spec uses `launchApp()` from `tests/e2e/electron-app.ts`. It runs the same production bundle (`.vite/build/main.js`) with the unfused Electron from `node_modules`.

Do not re-enable the inspect fuse to make tests attach. See [E2E_LAUNCH_ADR.md](./decisions/E2E_LAUNCH_ADR.md).

Specs share one store directory, so Playwright runs them with a single worker.

The schema diagram spec seeds its own schemas on top of the seeded database (`tests/support/diagram-fixture.ts`): a realistic shop schema and a generated schema of 1,500 tables with cycles, self-references, composite and cross-schema keys, partitions, unrelated tables and a table with no columns. The fixture runs in batches, because creating thousands of tables in one transaction exhausts the server's lock table. Set `PG_COMPASS_E2E_SCREENSHOT_DIR` to a directory to also save screenshots of the diagram (used for `docs/screenshots/er-diagram`).

## CI

`.github/workflows/ci.yml` runs on every pull request and push to `main`, cancelling superseded runs:
- `checks`: lint, format check, type check, `test:unit` and `test:integration` (PGlite).
- `postgres`: `test:integration:postgres` against a `postgis/postgis` service container. pgvector is not in that image, so vector cases skip.
- `e2e`: the full Playwright suite under `xvfb-run` against the same service. The HTML report and traces are uploaded as the `playwright-report` artifact on failure.

`.github/workflows/release-desktop.yml` runs on `v*` tags: the `checks` steps plus a dependency audit, then packages Windows and Linux builds, runs only the smoke spec on each, and publishes the release.

## Coverage Policy

Coverage is risk-based, not a single global percentage:
- `apps/desktop/src/main/**` must keep strong unit or integration coverage.
- `apps/desktop/src/preload.ts` must have contract coverage.
- renderer state hooks must have direct tests.
- critical user journeys must have named Playwright coverage.

Use [TEST_COVERAGE_MATRIX.md](./TEST_COVERAGE_MATRIX.md) as the source of truth for current feature coverage.

## TDD Rule

Every new desktop feature should start with a short feature test plan:
- the first failing unit or integration test
- the Electron or renderer seam that must be validated
- whether a Playwright scenario is required

Default sequence:
1. write the failing unit or integration test
2. implement the minimum code to pass
3. add or extend one higher-level test when the change affects user-visible flow or IPC wiring

Bug fixes must add a regression test.
