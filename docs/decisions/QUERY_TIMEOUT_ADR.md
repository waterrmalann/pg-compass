# Query Timeout ADR

## Description

A slow Data tab or Query tab read can hold a connection and load the database indefinitely. `docs/PERFORMANCE.md` asks for a configurable timeout.

## Decision

Add Settings → General → Query timeout, a whole number of seconds from 0 to 86,400, default 30. 0 means no app-imposed limit.

The main process re-reads the setting for every Data tab row load (`getRows`) and Query tab execution (`executeQuery`) and applies it with `set_config('statement_timeout', …, true)` inside the read-only transaction those paths already open. A stored value outside 0–86,400 is clamped, and a non-integer falls back to the default.

The app only tightens: one statement compares the session's `statement_timeout` (from `pg_settings`, in milliseconds) with the setting and sets it only when the session has none or a looser one. A stricter server, database or role limit stays in force, and with 0 nothing is set. When the app's limit was applied, a timeout is reported as "Query exceeded the N s timeout set in Settings"; otherwise it says the server's statement_timeout stopped the query. A user cancel (same SQLSTATE `57014`) is still reported as cancelled.

These read-only transactions, and exports, end with `ROLLBACK` rather than `COMMIT`: nothing needs keeping, and a `set_config(..., false)` in user SQL (`TimeZone`, `DateStyle`, `statement_timeout`) is undone instead of leaking to later work on the pooled client.

Exports, imports, backups, role DDL and internal metadata reads are not limited by it. The metadata reads keep their own fixed timeouts.

## Rationale

- 30 s: the app is for inspection, where a page of rows or an ad-hoc query normally returns in well under a second. Thirty seconds leaves room for a slow filter on a large table but stops an accidental full scan from running against a production database for minutes. The Query tab can also be cancelled, and the setting can be raised or turned off.
- Transaction-local scope means the value never leaks to the pooled session that the next, unrelated query reuses.
- Only tightening respects a DBA's stricter limit; the app setting must never become a way around it.
- Reading the setting in the main process, as read-only mode does, means the renderer cannot bypass it.

## Status

Accepted.

## Consequences

- Each limited read runs one extra `set_config` round trip.
- The timeout applies per statement, so the count and the page query each get the full budget.
- Long exports are unaffected; users who need long ad-hoc queries raise the limit or set 0.
