# Performance Considerations

Because PG compass is a database viewer, we cannot always ensure that the database or arbitrary queries will be performant. Traditional methods like indexes are not predictable. However, we can ensure that the app itself is performant and does not cause additional performance issues.

Queries for statistics and metadata should be optimized and should not cause additional load on the database. The app should also provide feedback to the user when queries are taking too long and allow them to cancel the query if needed.

## Pagination Required

Never load entire tables.

Use:

```sql
LIMIT
OFFSET
```

---

## Large Tables

Row counts should use:

```sql
SELECT reltuples
FROM pg_class
```

instead of full `COUNT(*)`.

## Query Timeouts

Prevent runaway queries. Settings → General → Query timeout (seconds, default 30, 0 = no limit) applies `statement_timeout` to Data tab row loading and Query tab execution. The main process re-reads it per query and sets it transaction-local, so it never leaks to pooled sessions. It only tightens: a stricter server, database or role `statement_timeout` stays in force, and the error then names the server's limit instead of Settings. Exports, imports, backups and role DDL are not limited. Internal metadata reads keep their own short timeouts (JSON key sampling 5 s, ER diagram 15 s). See `docs/decisions/QUERY_TIMEOUT_ADR.md`.

## Dropped Connections

Every pool and standalone client has an `error` listener, so a dropped connection (server restart, `pg_terminate_backend`, idle timeout, sleep) is logged instead of crashing the main process. A client that fails with a connection-level error is destroyed rather than returned to the pool; ordinary SQL errors keep the client. The next query opens a fresh connection.
