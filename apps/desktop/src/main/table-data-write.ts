import type { PoolClient, QueryResult } from "pg";
import {
  CTID_PATTERN,
  ROW_HASH_PATTERN,
  type DeleteRowParams,
  type DeleteRowsParams,
  type DeleteRowsResult,
  type InsertRowParams,
  type InsertRowResult,
  type RowLocation,
  type UpdateCellParams,
  type UpdateCellResult,
  type UpdateRowParams,
  type UpdateRowResult,
} from "../shared/types/table-data";
import { quoteIdent, withPoolClient } from "./pg-utils";
import {
  rowHashSql,
  rowLocationSelectSql,
  splitRowLocations,
} from "./table-data-utils";
import { getSettings } from "./settings-store";
import { bindAndCompile, parseDataQueryOrThrow } from "./query-dsl/prepare";

/**
 * Allow-listed Postgres type names that may appear as an explicit cast
 * (`$n::<cast>`) in the UPDATE we build. Anything outside this set is
 * rejected before reaching the database.
 *
 * Array types are spelled with the leading underscore form (`_int4`,
 * `_text`) so we never emit `int4[]` from user-controlled input.
 */
const SAFE_PG_CAST = new Set<string>([
  "text",
  "varchar",
  "bpchar",
  "name",
  "char",
  "citext",
  "bool",
  "int2",
  "int4",
  "int8",
  "oid",
  "float4",
  "float8",
  "numeric",
  "money",
  "uuid",
  "bytea",
  "json",
  "jsonb",
  "date",
  "time",
  "timetz",
  "timestamp",
  "timestamptz",
  "interval",
  "inet",
  "cidr",
  "macaddr",
  "macaddr8",
  "xml",
  "bit",
  "varbit",
  "regclass",
  "regtype",
  "int4range",
  "int8range",
  "numrange",
  "tsrange",
  "tstzrange",
  "daterange",
  "tsvector",
  "tsquery",
  "_text",
  "_varchar",
  "_bool",
  "_int2",
  "_int4",
  "_int8",
  "_float4",
  "_float8",
  "_numeric",
  "_uuid",
  "_json",
  "_jsonb",
  "_date",
  "_timestamp",
  "_timestamptz",
  "geometry",
  "geography",
  "vector",
]);

/**
 * Throws if `pgCast` is not on the allowlist. Keeping the check here (and
 * not in the renderer) ensures the main process remains authoritative.
 */
export function assertSafePgCast(pgCast: string): void {
  if (!SAFE_PG_CAST.has(pgCast)) {
    throw new Error(`Unsupported or unsafe cast: ${pgCast}`);
  }
}

/**
 * Verifies that `pgCast` refers to a user-defined enum type that actually
 * exists in the connected database. Use this branch only when the static
 * allowlist fails. The cast string must exactly match the catalog-derived
 * schema-qualified representation (`quote_ident(schema) || '.' ||
 * quote_ident(typname)`), which keeps the SQL interpolation safe without
 * relying on the session search_path.
 */
async function assertEnumCast(
  client: PoolClient,
  pgCast: string,
): Promise<void> {
  const result = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM pg_type t
       JOIN pg_namespace n ON n.oid = t.typnamespace
       WHERE t.typtype = 'e'
         AND (
           '"' || replace(n.nspname, '"', '""') || '"."'
           || replace(t.typname, '"', '""') || '"'
         ) = $1
     ) AS exists`,
    [pgCast],
  );
  if (!result.rows[0]?.exists) {
    throw new Error(`Unsupported or unsafe cast: ${pgCast}`);
  }
}

interface RowIdentityParams {
  schema: string;
  table: string;
  pkColumns: string[];
  pkValues: unknown[];
  rowLocation?: RowLocation;
}

/** Where a single-row write finds its row. */
interface RowTarget {
  /** The table to write; `ONLY` when the row is found by location. */
  relationSql: string;
  whereSql: string;
  whereValues: unknown[];
  /** Set when the row is found by `rowLocation`. */
  byLocation: boolean;
}

/**
 * Builds the WHERE clause for a single-row write, with placeholders numbered
 * from `firstPlaceholder`. A table without a primary key is matched by
 * location: the ctid, and a hash of the content that was read, so a slot
 * that now holds a different row (after VACUUM FULL, or reuse after a
 * delete) matches nothing. `ONLY` keeps the location from matching a row in
 * a child table created after the page loaded, since every heap numbers its
 * own rows.
 */
function resolveRowTarget(
  params: RowIdentityParams,
  firstPlaceholder: number,
  action: string,
): RowTarget {
  const qualifiedTable = `${quoteIdent(params.schema)}.${quoteIdent(params.table)}`;

  if (params.rowLocation !== undefined) {
    if (params.pkColumns.length > 0 || params.pkValues.length > 0) {
      throw new Error(
        `Cannot ${action}: give either a primary key or a row location, not both.`,
      );
    }
    const { ctid, rowHash } = params.rowLocation;
    if (!CTID_PATTERN.test(ctid) || !ROW_HASH_PATTERN.test(rowHash)) {
      throw new Error(`Cannot ${action}: invalid row location.`);
    }
    const ctidPlaceholder = `$${firstPlaceholder}`;
    const hashPlaceholder = `$${firstPlaceholder + 1}`;
    return {
      relationSql: `ONLY ${qualifiedTable}`,
      whereSql: `ctid = ${ctidPlaceholder}::tid AND ${rowHashSql(qualifiedTable)} = ${hashPlaceholder}`,
      whereValues: [ctid, rowHash],
      byLocation: true,
    };
  }

  if (params.pkColumns.length === 0) {
    throw new Error(
      `Cannot ${action}: the table has no primary key to target.`,
    );
  }
  if (params.pkColumns.length !== params.pkValues.length) {
    throw new Error(
      `Cannot ${action}: pkColumns and pkValues must have the same length.`,
    );
  }
  const whereSql = params.pkColumns
    .map((col, i) => `${quoteIdent(col)} = $${firstPlaceholder + i}`)
    .join(" AND ");
  return {
    relationSql: qualifiedTable,
    whereSql,
    whereValues: params.pkValues,
    byLocation: false,
  };
}

/**
 * A ctid is only a safe identity in an ordinary table: a view has none, a
 * foreign table's comes from the remote server, and a partitioned table's
 * rows live in several heaps. Checked inside the write's transaction.
 */
async function assertOrdinaryTable(
  client: PoolClient,
  schema: string,
  table: string,
): Promise<void> {
  const result = await client.query<{ relkind: string }>(
    `SELECT c.relkind
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = $1 AND c.relname = $2`,
    [schema, table],
  );
  if (result.rows[0]?.relkind !== "r") {
    throw new Error(
      "Only ordinary tables can find a row by its physical location (ctid).",
    );
  }
}

interface SingleRowResult {
  row: Record<string, unknown>;
  /** The row's new location, when the write found it by location. */
  rowLocation?: RowLocation;
}

/**
 * Runs an UPDATE (or DELETE) that must touch exactly one row, inside its own
 * transaction. A key can match more than one row (an inherited child table
 * holds its own copy of the parent's key), so the row count is checked
 * before COMMIT and any other count rolls the change back.
 *
 * `statementSql` is the statement up to its WHERE clause, e.g.
 * `UPDATE ONLY "s"."t" SET "c" = $1`. A row found by location also returns
 * its new location: an UPDATE writes a new row version somewhere else.
 */
async function writeSingleRow(
  client: PoolClient,
  statementSql: string,
  values: unknown[],
  target: RowTarget,
  identity: RowIdentityParams,
  description: string,
): Promise<SingleRowResult> {
  const qualifiedTable = `${quoteIdent(identity.schema)}.${quoteIdent(identity.table)}`;
  await client.query("BEGIN");
  try {
    if (target.byLocation) {
      await assertOrdinaryTable(client, identity.schema, identity.table);
    }
    const sql = `${statementSql} WHERE ${target.whereSql}`;
    const result = target.byLocation
      ? await client.query<unknown[]>({
          text: `${sql} RETURNING ${rowLocationSelectSql(qualifiedTable)}, *`,
          values,
          rowMode: "array",
        })
      : await client.query(`${sql} RETURNING *`, values);
    if (result.rowCount === 0) {
      throw new Error(
        target.byLocation
          ? "Row not found: it was changed, moved or deleted since it was loaded. Refresh and try again."
          : "Row not found: no rows matched the provided primary key.",
      );
    }
    if (result.rowCount && result.rowCount > 1) {
      throw new Error(
        `Unexpected row count (${result.rowCount}) from ${description}.`,
      );
    }
    await client.query("COMMIT");
    if (!target.byLocation) {
      return { row: result.rows[0] as Record<string, unknown> };
    }
    const split = splitRowLocations(result as QueryResult<unknown[]>);
    return { row: split.rows[0]!, rowLocation: split.rowLocations[0]! };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

export async function updateCell(
  params: UpdateCellParams,
): Promise<UpdateCellResult> {
  const settings = getSettings();
  if (settings.general.readOnlyMode) {
    throw new Error("Cannot update cell: read-only mode is enabled.");
  }

  // The row identity's placeholders follow the new value's `$1`, if any.
  const firstIdentityPlaceholder = params.setNull ? 1 : 2;
  const target = resolveRowTarget(
    params,
    firstIdentityPlaceholder,
    "update cell",
  );

  const castInAllowlist = params.setNull || SAFE_PG_CAST.has(params.pgCast);

  return withPoolClient(params.connectionId, async (client) => {
    if (!params.setNull && !castInAllowlist) {
      await assertEnumCast(client, params.pgCast);
    }

    const columnIdent = quoteIdent(params.column);
    const setClause = params.setNull
      ? `${columnIdent} = NULL`
      : `${columnIdent} = $1::${params.pgCast}`;

    const values = params.setNull
      ? target.whereValues
      : [params.newValue, ...target.whereValues];

    const statementSql = `UPDATE ${target.relationSql} SET ${setClause}`;
    return writeSingleRow(
      client,
      statementSql,
      values,
      target,
      params,
      "cell update",
    );
  });
}

/**
 * Atomic multi-column update of a single row. Every change in `params.changes`
 * lands in one `UPDATE … SET col1=$1, col2=$2 WHERE pk…` statement, which
 * Postgres applies atomically: a failing CHECK / FK / type cast on any field
 * rolls the entire row back. There is no partial-success path.
 *
 * Mirrors `updateCell` for read-only enforcement, PK guards, and cast
 * allow-listing. Identifier injection is prevented by `quoteIdent`; user
 * values travel exclusively through bound parameters.
 */
export async function updateRow(
  params: UpdateRowParams,
): Promise<UpdateRowResult> {
  const settings = getSettings();
  if (settings.general.readOnlyMode) {
    throw new Error("Cannot update row: read-only mode is enabled.");
  }

  // Identity placeholders come after every SET placeholder so numbering is
  // dense and stable regardless of how many setNull entries appear.
  const boundChangeCount = params.changes.filter(
    (change) => !change.setNull,
  ).length;
  const target = resolveRowTarget(params, boundChangeCount + 1, "update row");

  if (params.changes.length === 0) {
    throw new Error("Cannot update row: no changes to apply.");
  }

  // Reject duplicate columns up front — Postgres would error too, but
  // catching it here gives a clearer message and avoids a wasted round-trip.
  const seenColumns = new Set<string>();
  for (const change of params.changes) {
    if (seenColumns.has(change.column)) {
      throw new Error(
        `Cannot update row: duplicate change for column "${change.column}".`,
      );
    }
    seenColumns.add(change.column);
  }

  // Partition casts into allow-listed (static) and enum candidates so we can
  // verify the latter once we have a pool client.
  const enumCasts: string[] = [];
  for (const change of params.changes) {
    if (change.setNull) continue;
    if (!SAFE_PG_CAST.has(change.pgCast)) {
      enumCasts.push(change.pgCast);
    }
  }

  return withPoolClient(params.connectionId, async (client) => {
    for (const pgCast of enumCasts) {
      await assertEnumCast(client, pgCast);
    }

    const setParts: string[] = [];
    const setValues: unknown[] = [];
    for (const change of params.changes) {
      const columnIdent = quoteIdent(change.column);
      if (change.setNull) {
        setParts.push(`${columnIdent} = NULL`);
      } else {
        setValues.push(change.newValue);
        setParts.push(
          `${columnIdent} = $${setValues.length}::${change.pgCast}`,
        );
      }
    }

    const values = [...setValues, ...target.whereValues];

    const statementSql = `UPDATE ${target.relationSql} SET ${setParts.join(", ")}`;
    return writeSingleRow(
      client,
      statementSql,
      values,
      target,
      params,
      "row update",
    );
  });
}

/**
 * Insert a single row. Columns the caller omits from `changes` are left out
 * of the statement entirely so the database default (or NULL) applies; an
 * empty `changes` array emits `INSERT … DEFAULT VALUES`. `setNull` writes a
 * literal `NULL`; every other value travels as a bound `$n::cast` parameter.
 *
 * Shares `updateRow`'s read-only gate, duplicate-column guard, and cast
 * allow-listing. Identifier injection is prevented by `quoteIdent`.
 */
export async function insertRow(
  params: InsertRowParams,
): Promise<InsertRowResult> {
  const settings = getSettings();
  if (settings.general.readOnlyMode) {
    throw new Error("Cannot insert row: read-only mode is enabled.");
  }

  const seenColumns = new Set<string>();
  for (const change of params.changes) {
    if (seenColumns.has(change.column)) {
      throw new Error(
        `Cannot insert row: duplicate value for column "${change.column}".`,
      );
    }
    seenColumns.add(change.column);
  }

  const enumCasts: string[] = [];
  for (const change of params.changes) {
    if (change.setNull) continue;
    if (!SAFE_PG_CAST.has(change.pgCast)) {
      enumCasts.push(change.pgCast);
    }
  }

  return withPoolClient(params.connectionId, async (client) => {
    for (const pgCast of enumCasts) {
      await assertEnumCast(client, pgCast);
    }

    const qualifiedTable = `${quoteIdent(params.schema)}.${quoteIdent(params.table)}`;

    if (params.changes.length === 0) {
      const result = await client.query(
        `INSERT INTO ${qualifiedTable} DEFAULT VALUES RETURNING *`,
      );
      return { row: result.rows[0] as Record<string, unknown> };
    }

    const columnIdents: string[] = [];
    const valueExprs: string[] = [];
    const values: unknown[] = [];
    for (const change of params.changes) {
      columnIdents.push(quoteIdent(change.column));
      if (change.setNull) {
        valueExprs.push("NULL");
      } else {
        values.push(change.newValue);
        valueExprs.push(`$${values.length}::${change.pgCast}`);
      }
    }

    const sql = `INSERT INTO ${qualifiedTable} (${columnIdents.join(", ")}) VALUES (${valueExprs.join(", ")}) RETURNING *`;
    const result = await client.query(sql, values);
    return { row: result.rows[0] as Record<string, unknown> };
  });
}

export async function deleteRows(
  params: DeleteRowsParams,
): Promise<DeleteRowsResult> {
  const settings = getSettings();
  if (settings.general.readOnlyMode) {
    throw new Error("Cannot delete rows: read-only mode is enabled.");
  }

  // Only the filter decides which rows are deleted; projection, sort,
  // skip and limit never apply. Syntax errors fail before any database work.
  const ast = parseDataQueryOrThrow({
    filter: params.filter,
    projection: "",
    sort: "",
    skip: "",
    limit: "",
  });

  return withPoolClient(params.connectionId, async (client) => {
    const qualifiedTable = `${quoteIdent(params.schema)}.${quoteIdent(params.table)}`;
    await client.query("BEGIN");
    try {
      // Recompile against the catalog inside the delete's own transaction:
      // a column dropped or retyped since the preview fails closed here.
      // The lock is taken before binding, so an ALTER TABLE can't slip in
      // between reading the catalog and running the DELETE.
      const { metadata, compiled } = await bindAndCompile(
        client,
        params.schema,
        params.table,
        ast,
        "ROW EXCLUSIVE",
      );
      if (metadata.kind !== "table") {
        throw new Error("Cannot delete rows: only tables support deletion.");
      }
      const whereFragment = compiled.whereSql
        ? ` WHERE ${compiled.whereSql}`
        : "";
      // The filter is compiled DSL: catalog-bound quoted identifiers,
      // operators from a closed set, and values as parameters only
      // (codebase-consistency ADR).
      const result = await client.query(
        `DELETE FROM ${qualifiedTable}${whereFragment}`,
        compiled.filterValues,
      );
      await client.query("COMMIT");
      return { deletedCount: result.rowCount ?? 0 };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  });
}

/**
 * Deletes the single row identified by its primary key. Used to undo an
 * insert, so a key that matches no row, or more than one (an inherited child
 * table), rolls back instead of deleting.
 */
export async function deleteRow(params: DeleteRowParams): Promise<void> {
  const settings = getSettings();
  if (settings.general.readOnlyMode) {
    throw new Error("Cannot delete row: read-only mode is enabled.");
  }

  // Primary key only: its one caller undoes an insert, and an inserted row
  // in a table without a primary key is not offered an Undo.
  const target = resolveRowTarget(params, 1, "delete row");

  await withPoolClient(params.connectionId, async (client) => {
    const statementSql = `DELETE FROM ${target.relationSql}`;
    await writeSingleRow(
      client,
      statementSql,
      target.whereValues,
      target,
      params,
      "row delete",
    );
  });
}
