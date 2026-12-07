import type { ClientBase } from "pg";
import {
  DEFAULT_APP_SETTINGS,
  MAX_QUERY_TIMEOUT_SECONDS,
} from "../shared/types/settings";
import { getSettings } from "./settings-store";

/**
 * The user's query timeout in seconds, re-read from the store on every call
 * so a change in Settings applies to the next query. 0 means no limit. A
 * hand-edited settings file can hold anything, so a non-integer falls back
 * to the default and an out-of-range integer is clamped.
 */
export function readQueryTimeoutSeconds(): number {
  const seconds: unknown = getSettings().general.queryTimeoutSeconds;
  if (typeof seconds !== "number" || !Number.isInteger(seconds)) {
    return DEFAULT_APP_SETTINGS.general.queryTimeoutSeconds;
  }
  if (seconds < 0) return 0;
  if (seconds > MAX_QUERY_TIMEOUT_SECONDS) return MAX_QUERY_TIMEOUT_SECONDS;
  return seconds;
}

/**
 * Sets the app's limit only when the session has none or a looser one, so a
 * stricter server, database or role statement_timeout stays in force.
 * `pg_settings.setting` is in milliseconds, and a bare number passed to
 * set_config is read as milliseconds too.
 */
const TIGHTEN_STATEMENT_TIMEOUT_SQL = `
  SELECT CASE
           WHEN setting::bigint = 0 OR setting::bigint > $1::bigint
             THEN set_config('statement_timeout', $1::text, true) IS NOT NULL
           ELSE false
         END AS applied
    FROM pg_settings
   WHERE name = 'statement_timeout'`;

/**
 * Apply the user's query timeout to the current transaction. `SET LOCAL`
 * semantics (`set_config(..., true)`) end with the transaction, so the
 * setting never leaks to the pooled session. The app only tightens: with 0,
 * or when the session's own statement_timeout is already stricter, nothing
 * is set. Returns the seconds the app applied, or 0 when it set nothing.
 */
export async function applyQueryTimeout(client: ClientBase): Promise<number> {
  const seconds = readQueryTimeoutSeconds();
  if (seconds === 0) return 0;
  const milliseconds = String(seconds * 1000);
  const result = await client.query<{ applied: boolean }>(
    TIGHTEN_STATEMENT_TIMEOUT_SQL,
    [milliseconds],
  );
  const applied = result.rows[0]?.applied === true;
  return applied ? seconds : 0;
}

/** PostgreSQL reports both a statement timeout and a cancel as 57014. */
export function isQueryCanceledError(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === "57014";
}

/** A 57014 raised by statement_timeout rather than a cancel request. */
export function isStatementTimeoutError(err: unknown): boolean {
  if (!isQueryCanceledError(err)) return false;
  const message = (err as { message?: unknown }).message;
  return typeof message === "string" && /statement timeout/i.test(message);
}

export function queryTimeoutError(seconds: number): Error {
  return new Error(
    `Query exceeded the ${seconds} s timeout set in Settings. Narrow the query or raise the timeout in Settings → General.`,
  );
}

/** The session's own (server, database or role) statement_timeout fired. */
export function serverQueryTimeoutError(): Error {
  return new Error(
    "Query was stopped by the server's statement_timeout, which is set on the server, database or role and is stricter than the timeout in Settings. Narrow the query or ask the database owner to raise it.",
  );
}
