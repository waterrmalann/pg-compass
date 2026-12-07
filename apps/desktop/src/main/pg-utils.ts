import { Client, Pool } from "pg";
import type { PoolClient, QueryConfig } from "pg";
import net from "node:net";
import tls from "node:tls";
import { parse as parseConnectionString } from "pg-connection-string";
import type { ConnectionConfig } from "../shared/types/connection";
import { readConnectionFile } from "./connection-files";
import { getConnectionById } from "./connection-store";
import { closeAllTunnels, closeTunnel, ensureTunnel } from "./ssh-tunnel";

type ExtendedQueryConfig = QueryConfig & { queryMode: "extended" };

/**
 * Force PostgreSQL's extended protocol for SQL that contains a renderer-
 * authored fragment. Extended parsing rejects stacked statements.
 */
export function extendedQuery(text: string): ExtendedQueryConfig {
  return { text, queryMode: "extended" };
}

// ---------------------------------------------------------------------------
// Connection config
// ---------------------------------------------------------------------------

export interface PgConfigOptions {
  /** Local port of the connection's SSH tunnel (see ssh-tunnel.ts). */
  tunnelPort?: number;
}

/**
 * Build a pg connection config from a ConnectionConfig. A tunnelled
 * connection needs its tunnel's port: use resolvePgConfig, which opens it.
 */
export function buildPgConfig(
  connection: ConnectionConfig,
  options: PgConfigOptions = {},
) {
  // Never connect straight to the database host when the user asked for a
  // tunnel: that would send their traffic somewhere they did not intend.
  if (connection.ssh?.enabled && options.tunnelPort === undefined) {
    throw new Error(
      `"${connection.label}" connects through an SSH tunnel that is not open.`,
    );
  }

  const config: Record<string, unknown> =
    connection.mode === "uri" && connection.uri
      ? { connectionString: connection.uri }
      : buildFieldPgConfig(connection);

  if (connection.ssl?.enabled) {
    config.ssl = buildPgSslConfig(connection);
  }

  if (options.tunnelPort !== undefined) {
    return buildTunnelledPgConfig(config, options.tunnelPort);
  }

  return config;
}

/**
 * Route a pg config through the tunnel. node-pg lets a connection string's
 * settings (sslmode included) override explicit keys, so a URI is expanded
 * here first, the way node-pg would, to make the TLS options final.
 */
function buildTunnelledPgConfig(
  config: Record<string, unknown>,
  tunnelPort: number,
): Record<string, unknown> {
  let expanded = config;
  if (typeof config.connectionString === "string") {
    const { connectionString, ...explicit } = config;
    expanded = { ...explicit, ...parseConnectionString(connectionString) };
  }

  if (expanded.ssl) {
    const databaseHost = String(expanded.host ?? "");
    const ssl: tls.ConnectionOptions =
      expanded.ssl === true ? {} : { ...(expanded.ssl as object) };
    // node-pg sets no TLS servername for an IP address host, so Node would
    // check the certificate against the tunnel's 127.0.0.1 instead.
    ssl.checkServerIdentity = (_tunnelHost, certificate) =>
      tls.checkServerIdentity(databaseHost, certificate);
    expanded.ssl = ssl;
  }

  expanded.stream = createTunnelStream(tunnelPort);
  return expanded;
}

/**
 * node-pg still believes it connects to the database host, so TLS checks the
 * certificate against that name; only the socket goes to the tunnel.
 */
function createTunnelStream(tunnelPort: number): () => net.Socket {
  return () => {
    const socket = new net.Socket();
    const connect = socket.connect.bind(socket);
    const connectToTunnel = () => connect(tunnelPort, "127.0.0.1");
    socket.connect = connectToTunnel as typeof socket.connect;
    return socket;
  };
}

/** buildPgConfig, opening the connection's SSH tunnel first when it has one. */
export async function resolvePgConfig(
  connection: ConnectionConfig,
): Promise<Record<string, unknown>> {
  const tunnelPort = await ensureTunnel(connection);
  return buildPgConfig(connection, { tunnelPort });
}

/**
 * Build a pg config for another database on the same server as `connection`.
 * node-pg lets a connection string override explicit keys, so URI connections
 * carry the database in the URI path. pg decodes that path with `decodeURI`,
 * which cannot restore every character; names that would not round-trip are
 * refused rather than silently connecting to a different database.
 */
export function buildPgConfigForDatabase(
  connection: ConnectionConfig,
  database: string,
  options: PgConfigOptions = {},
): Record<string, unknown> {
  // Tunnelled configs are already expanded from the URI (no connectionString).
  const baseConfig = buildPgConfig(connection, options);
  if (typeof baseConfig.connectionString !== "string") {
    return { ...baseConfig, database };
  }

  const url = new URL(baseConfig.connectionString);
  const encodedDatabase = encodeURI(database).replace(/[?#]/g, (character) =>
    encodeURIComponent(character),
  );
  url.pathname = `/${encodedDatabase}`;
  const connectionString = url.toString();

  const parsedPath = new URL(connectionString).pathname.slice(1);
  if (decodeURI(parsedPath) !== database) {
    throw new Error(
      `Database "${database}" cannot be addressed through this connection's URI. Use a field-based connection instead.`,
    );
  }
  return { ...baseConfig, connectionString };
}

function buildFieldPgConfig(
  connection: ConnectionConfig,
): Record<string, unknown> {
  const fields = connection.fields;
  if (!fields)
    throw new Error('Connection fields are required when mode is "fields".');

  return {
    host: fields.host,
    port: fields.port,
    database: fields.database,
    user: fields.user,
    password: fields.password,
  };
}

/** Resolve a connection's SSL settings to actual PEM content (ca/cert/key). */
export function buildPgSslConfig(
  connection: ConnectionConfig,
): Record<string, unknown> {
  const ssl = connection.ssl;
  if (!ssl?.enabled) return {};

  return {
    rejectUnauthorized: ssl.rejectUnauthorized ?? true,
    ...(ssl.ca ? { ca: resolveSslCa(ssl.ca, ssl.caSource ?? "file") } : {}),
    ...(ssl.cert
      ? { cert: readConnectionFile(ssl.cert, "SSL client certificate") }
      : {}),
    ...(ssl.key ? { key: readConnectionFile(ssl.key, "SSL client key") } : {}),
  };
}

function resolveSslCa(value: string, source: "file" | "inline"): string {
  if (source === "file") {
    return readConnectionFile(value, "SSL CA certificate");
  }

  return normalizeInlineCa(value);
}

function normalizeInlineCa(value: string): string {
  const trimmed = value.trim();
  if (isPemCertificate(trimmed)) {
    return trimmed;
  }

  const compact = trimmed.replace(/\s+/g, "");
  if (!looksLikeBase64(compact)) {
    throw new Error(
      "Inline SSL CA must be PEM text or a base64-encoded PEM certificate.",
    );
  }

  const decoded = Buffer.from(compact, "base64").toString("utf8").trim();
  if (!isPemCertificate(decoded)) {
    throw new Error("Inline SSL CA must decode to a PEM certificate.");
  }

  return decoded;
}

function isPemCertificate(value: string): boolean {
  return value.startsWith("-----BEGIN CERTIFICATE-----");
}

function looksLikeBase64(value: string): boolean {
  if (!value || value.length % 4 === 1) return false;
  return value.startsWith("LS0t") && /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}

/** Quote a PostgreSQL identifier to prevent SQL injection. */
export function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/**
 * Safely quote a string literal for DDL that can't accept a bound
 * parameter — PostgreSQL's grammar rejects `$1` in places like
 * `ALTER ROLE ... PASSWORD '...'` or `COMMENT ON ... IS '...'`, so these
 * values have to be embedded as a literal. Manual `'`-doubling is only a
 * correct escape when `standard_conforming_strings = on` (the default
 * since PG 9.1, but not guaranteed) — a value ending in a backslash on a
 * server with it `off` could swallow the closing quote and break out of
 * the literal. Asking the server to quote it via `quote_literal()` is
 * correct regardless of that setting, since it accounts for the server's
 * own escaping rules.
 */
export async function quoteLiteral(
  client: Pick<Client, "query">,
  value: string,
): Promise<string> {
  const result = await client.query<{ quoted: string }>(
    "SELECT quote_literal($1) AS quoted",
    [value],
  );
  return result.rows[0]!.quoted;
}

// ---------------------------------------------------------------------------
// Connection pooling
// ---------------------------------------------------------------------------

const pools = new Map<string, Pool>();
/**
 * Bumped by destroyPool, so a pool whose config was resolved before an edit
 * or delete (while its tunnel opened) is never cached.
 */
const poolGenerations = new Map<string, number>();

/**
 * Log a connection error without the error object itself: pg-pool attaches
 * the client (and so its config, password included) to idle-client errors.
 */
function logConnectionError(source: string, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: unknown } | null)?.code;
  const codeSuffix = typeof code === "string" ? ` (${code})` : "";
  console.error(`[pg-utils] ${source}: ${message}${codeSuffix}`);
}

// SQLSTATEs after which the server has closed (or is closing) the session:
// class 08 (connection exception), admin/crash shutdown, cannot connect now.
const CONNECTION_SQLSTATE_PREFIX = "08";
const SESSION_ENDED_SQLSTATES = new Set(["57P01", "57P02", "57P03"]);
/**
 * Node socket errors that mean the connection is gone. Other Node codes
 * (ENOENT, EACCES, ERR_*) come from file or argument work inside a callback
 * and leave the session healthy.
 */
const SOCKET_ERROR_CODES = new Set([
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ECONNABORTED",
]);

/**
 * True when an error means the client's connection is unusable, as opposed
 * to an ordinary SQL error after which the session is still healthy.
 */
export function isConnectionLevelError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  if (typeof code === "string") {
    if (code.startsWith(CONNECTION_SQLSTATE_PREFIX)) return true;
    if (SESSION_ENDED_SQLSTATES.has(code)) return true;
    if (SOCKET_ERROR_CODES.has(code)) return true;
    return false;
  }
  return /connection terminated|not queryable/i.test(err.message);
}

/** Get or create a connection pool for a given connection ID. */
async function getOrCreatePool(connectionId: string): Promise<Pool> {
  const existing = pools.get(connectionId);
  if (existing) return existing;

  const connection = getConnectionById(connectionId);
  if (!connection) throw new Error("Connection not found.");

  const generation = poolGenerations.get(connectionId) ?? 0;
  const config = await resolvePgConfig(connection);
  if ((poolGenerations.get(connectionId) ?? 0) !== generation) {
    // The connection changed while its tunnel opened: use the new settings.
    return getOrCreatePool(connectionId);
  }
  // Another caller may have created the pool while the tunnel opened.
  const created = pools.get(connectionId);
  if (created) return created;

  const pool = new Pool({ ...config, max: 5 });
  // An idle client whose connection drops (server restart,
  // pg_terminate_backend, idle_session_timeout, sleep) makes the pool emit
  // `error`; without a listener that is an uncaught exception in the main
  // process. pg-pool has already removed the broken client, so the next
  // query opens a fresh connection; the rest of the pool stays usable.
  pool.on("error", (err) => {
    logConnectionError(`idle connection lost (${connectionId})`, err);
  });
  pools.set(connectionId, pool);
  return pool;
}

/** Run a function with a pooled client, automatically releasing it afterwards. */
export async function withPoolClient<T>(
  connectionId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const pool = await getOrCreatePool(connectionId);
  const client = await pool.connect();

  // pg-pool removes its own error listener while a client is checked out,
  // so a connection dropped mid-checkout would otherwise be uncaught. Any
  // query in flight already rejects with the same error.
  let clientError: Error | undefined;
  const onClientError = (err: Error) => {
    clientError = err;
  };
  client.on("error", onClientError);

  let thrownConnectionError: Error | undefined;
  try {
    return await fn(client);
  } catch (err) {
    if (isConnectionLevelError(err)) {
      thrownConnectionError = err as Error;
    }
    throw err;
  } finally {
    client.removeListener("error", onClientError);
    // A truthy argument makes pg-pool destroy the client instead of reusing
    // it. Ordinary SQL errors leave the session healthy, so only connection
    // failures discard it.
    const releaseError = clientError ?? thrownConnectionError;
    if (releaseError) {
      logConnectionError(
        `discarding broken connection (${connectionId})`,
        releaseError,
      );
    }
    client.release(releaseError);
  }
}

/** Create a standalone client that cannot crash the process on a dropped connection. */
function createStandaloneClient(config: Record<string, unknown>): Client {
  const client = new Client(config);
  // Errors during a query reject that query; this only stops an error
  // emitted between queries from becoming an uncaught exception.
  client.on("error", (err) => {
    logConnectionError("dedicated connection lost", err);
  });
  return client;
}

/**
 * Run a one-off operation outside the shared pool. Cancellation uses this so
 * it remains available even when every pooled client is occupied by work.
 */
export async function withDedicatedClient<T>(
  connectionId: string,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const connection = getConnectionById(connectionId);
  if (!connection) throw new Error("Connection not found.");
  const client = createStandaloneClient(await resolvePgConfig(connection));
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/**
 * Run a one-off operation against another database on the same server as the
 * saved connection (grants and trigger toggles must run in the database that
 * owns the objects). Callers must not hold a pooled client while waiting.
 */
export async function withDatabaseClient<T>(
  connectionId: string,
  database: string,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const connection = getConnectionById(connectionId);
  if (!connection) throw new Error("Connection not found.");
  const tunnelPort = await ensureTunnel(connection);
  const client = createStandaloneClient(
    buildPgConfigForDatabase(connection, database, { tunnelPort }),
  );
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/**
 * Destroy the pool and SSH tunnel for a specific connection (e.g. after a
 * config change or deletion).
 */
export async function destroyPool(connectionId: string): Promise<void> {
  const pool = pools.get(connectionId);
  pools.delete(connectionId);
  poolGenerations.set(
    connectionId,
    (poolGenerations.get(connectionId) ?? 0) + 1,
  );
  try {
    await pool?.end();
  } catch (err) {
    console.error(`[pg-utils] destroyPool(${connectionId}) failed:`, err);
  }
  await closeTunnel(connectionId);
}

/** Destroy all connection pools and SSH tunnels (e.g. on app quit). */
export async function destroyAllPools(): Promise<void> {
  const entries = Array.from(pools.entries());
  pools.clear();
  await Promise.all(
    entries.map(async ([id, pool]) => {
      try {
        await pool.end();
      } catch (err) {
        console.error(`[pg-utils] destroyAllPools: pool ${id} failed:`, err);
      }
    }),
  );
  await closeAllTunnels();
}
