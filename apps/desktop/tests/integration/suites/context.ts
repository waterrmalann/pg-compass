/**
 * Shared state and fixtures for the integration area files. The runner
 * (`table-data.suite.ts`) seeds one database per run and hands every area a
 * context whose connection values are read lazily, after `beforeAll`.
 */
export interface IntegrationContext {
  readonly label: string;
  readonly connectionId: string;
  readonly connectionUrl: string;
  /**
   * PGlite serves one connection at a time and only frees it once it sees
   * the close; resolves when the next connection will be accepted. A no-op
   * on PostgreSQL.
   */
  waitForFreeConnection(): Promise<void>;
}

export const INJECTION_COLUMN = 'evil"col; DROP TABLE x; --';
export const NO_QUERY = {
  filter: "",
  projection: "",
  sort: "",
  skip: "",
  limit: "",
};

// -----------------------------------------------------------------------
// updateCell — failures
// -----------------------------------------------------------------------

// An inherited child shares the parent's primary-key value, so an UPDATE
// on the parent by that key matches two rows.
export async function resetInheritedPair(connectionId: string): Promise<void> {
  const { withPoolClient } = await import("@/main/pg-utils");
  await withPoolClient(connectionId, async (client) => {
    await client.query("DROP TABLE IF EXISTS app.inherit_parent CASCADE");
    await client.query(
      "CREATE TABLE app.inherit_parent (id INT PRIMARY KEY, v TEXT NOT NULL)",
    );
    await client.query(
      "CREATE TABLE app.inherit_child () INHERITS (app.inherit_parent)",
    );
    await client.query("INSERT INTO app.inherit_parent VALUES (1, 'original')");
    await client.query("INSERT INTO app.inherit_child VALUES (1, 'original')");
  });
}

export async function readInheritedPair(
  connectionId: string,
): Promise<string[]> {
  const { withPoolClient } = await import("@/main/pg-utils");
  return withPoolClient(connectionId, async (client) => {
    const result = await client.query<{ v: string }>(
      "SELECT v FROM app.inherit_parent ORDER BY tableoid",
    );
    return result.rows.map((row) => row.v);
  });
}

// -----------------------------------------------------------------------
// deleteRows
// -----------------------------------------------------------------------

export async function resetDeleteTarget(connectionId: string): Promise<void> {
  const { withPoolClient } = await import("@/main/pg-utils");
  await withPoolClient(connectionId, async (client) => {
    await client.query("DROP TABLE IF EXISTS app.delete_target");
    await client.query(
      "CREATE TABLE app.delete_target (id SERIAL PRIMARY KEY, category TEXT NOT NULL)",
    );
    await client.query(
      "INSERT INTO app.delete_target (category) VALUES ('old'), ('old'), ('old'), ('keep'), ('keep')",
    );
  });
}

export async function countDeleteTarget(
  connectionId: string,
  where = "TRUE",
): Promise<number> {
  const { withPoolClient } = await import("@/main/pg-utils");
  return withPoolClient(connectionId, async (client) => {
    const result = await client.query<{ count: string }>(
      `SELECT count(*) AS count FROM app.delete_target WHERE ${where}`,
    );
    return Number.parseInt(result.rows[0]!.count, 10);
  });
}

// -----------------------------------------------------------------------
// Tables without a primary key (rows found by ctid)
// -----------------------------------------------------------------------

/**
 * A table with no primary key or unique index, holding two identical rows
 * ('twin', 1) and one other ('solo', 2). Its rows can only be told apart by
 * their physical location.
 */
export async function resetNoKeyTable(connectionId: string): Promise<void> {
  const { withPoolClient } = await import("@/main/pg-utils");
  await withPoolClient(connectionId, async (client) => {
    await client.query("DROP TABLE IF EXISTS app.no_key_rows");
    await client.query(
      "CREATE TABLE app.no_key_rows (label TEXT NOT NULL, qty INT)",
    );
    await client.query(
      "INSERT INTO app.no_key_rows VALUES ('twin', 1), ('twin', 1), ('solo', 2)",
    );
  });
}

/** Every row as `label:qty`, sorted, so tests can compare whole tables. */
export async function readNoKeyTable(connectionId: string): Promise<string[]> {
  const { withPoolClient } = await import("@/main/pg-utils");
  return withPoolClient(connectionId, async (client) => {
    const result = await client.query<{ entry: string }>(
      "SELECT label || ':' || coalesce(qty::text, 'null') AS entry FROM app.no_key_rows ORDER BY 1",
    );
    return result.rows.map((row) => row.entry);
  });
}
