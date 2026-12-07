import { BrowserWindow, dialog } from "electron";
import { ConnectionChannels } from "../shared/constants/ipc-channels";
import type {
  DatabaseView,
  DatabaseSchema,
  SchemaTreeOptions,
  TableStats,
} from "../shared/types/connection";
import {
  getAllConnections,
  getConnectionById,
  createConnection,
  updateConnection,
  deleteConnection,
  toggleFavourite,
} from "./connection-store";
import { destroyPool, withDedicatedClient, withPoolClient } from "./pg-utils";
import {
  validateConnectionId,
  validateConnectionInput,
  validateSchemaDiagramParams,
  validateSchemaTreeOptions,
} from "./ipc-validation/connections";
import { validateOpenDialogOptions } from "./ipc-validation/dialogs";
import { registerIpcHandler } from "./ipc-security";
import { getSchemaDiagram } from "./schema-diagram";

interface PgTableRow {
  schema_name: string;
  table_name: string;
}

interface PgViewRow {
  schema_name: string;
  view_name: string;
  definition: string | null;
}

interface PgTableStatsRow {
  schema_name: string;
  table_name: string;
  estimated_row_count: number | string | null;
  size_on_disk: string | null;
}

export function parseEstimatedRowCount(
  value: number | string | null,
): number | null {
  if (value == null) {
    return null;
  }

  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    return null;
  }

  return Math.max(0, Math.round(parsed));
}

interface PgSchemaRow {
  schema_name: string;
}

export function getSchemaFilterSql(
  includeInternalSchemas: boolean,
  column: string,
): string {
  if (includeInternalSchemas) {
    return "";
  }

  return `
      AND ${column} NOT IN ('pg_catalog', 'information_schema')
      AND ${column} NOT LIKE 'pg_toast%'
      AND ${column} NOT LIKE 'pg_temp%'
    `;
}

export async function getSchemaTree(
  connectionId: string,
  options?: SchemaTreeOptions,
): Promise<DatabaseSchema[]> {
  const includeInternalSchemas = options?.includeInternalSchemas ?? false;

  return withPoolClient(connectionId, async (client) => {
    const schemaFilterSql = getSchemaFilterSql(
      includeInternalSchemas,
      "schema_name",
    );
    const tableFilterSql = getSchemaFilterSql(
      includeInternalSchemas,
      "schemaname",
    );

    const schemaResult = await client.query<PgSchemaRow>(`
      SELECT schema_name
      FROM information_schema.schemata
      WHERE 1 = 1
      ${schemaFilterSql}
      ORDER BY schema_name
    `);

    const result = await client.query<PgTableRow>(`
      SELECT
        schemaname AS schema_name,
        tablename AS table_name
      FROM pg_tables
      WHERE 1 = 1
      ${tableFilterSql}
      ORDER BY schemaname, tablename
    `);

    const viewResult = await client.query<PgViewRow>(`
      SELECT
        n.nspname AS schema_name,
        c.relname AS view_name,
        pg_get_viewdef(c.oid, true) AS definition
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('v', 'm')
      ${getSchemaFilterSql(includeInternalSchemas, "n.nspname")}
      ORDER BY n.nspname, c.relname
    `);

    // Sizes are catalog estimates, like the row counts: pages recorded by the
    // last VACUUM/ANALYZE for the table, its TOAST table and all their
    // indexes. pg_total_relation_size stats every file of every relation,
    // which took minutes for a few thousand tables. Unknown until the table
    // has been vacuumed or analyzed.
    const statsResult = await client.query<PgTableStatsRow>(`
      SELECT
        n.nspname AS schema_name,
        c.relname AS table_name,
        CASE
          WHEN c.reltuples < 0 THEN NULL
          ELSE c.reltuples::bigint
        END AS estimated_row_count,
        CASE
          WHEN c.reltuples < 0 THEN NULL
          ELSE pg_size_pretty(
            (
              c.relpages::bigint
              + COALESCE(toast.relpages, 0)
              + COALESCE(
                  (
                    SELECT sum(i.relpages)
                    FROM pg_index x
                    JOIN pg_class i ON i.oid = x.indexrelid
                    WHERE x.indrelid IN (c.oid, c.reltoastrelid)
                  ),
                  0
                )
            ) * current_setting('block_size')::bigint
          )
        END AS size_on_disk
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_class toast ON toast.oid = c.reltoastrelid
      WHERE c.relkind IN ('r', 'p')
      ${getSchemaFilterSql(includeInternalSchemas, "n.nspname")}
      ORDER BY n.nspname, c.relname
    `);

    const schemaMap = new Map<
      string,
      { tables: string[]; views: DatabaseView[] }
    >(
      schemaResult.rows.map((row) => [
        row.schema_name,
        { tables: [], views: [] },
      ]),
    );
    const statsMap = new Map<string, Record<string, TableStats>>();

    for (const row of statsResult.rows) {
      const schemaStats = statsMap.get(row.schema_name) ?? {};
      schemaStats[row.table_name] = {
        estimatedRowCount: parseEstimatedRowCount(row.estimated_row_count),
        sizeOnDisk: row.size_on_disk,
      };
      statsMap.set(row.schema_name, schemaStats);
    }

    for (const row of result.rows) {
      const schema = schemaMap.get(row.schema_name);
      if (schema) {
        schema.tables.push(row.table_name);
      } else {
        schemaMap.set(row.schema_name, {
          tables: [row.table_name],
          views: [],
        });
      }
    }

    for (const row of viewResult.rows) {
      const schema = schemaMap.get(row.schema_name);
      const view = {
        name: row.view_name,
        definition: row.definition,
      };

      if (schema) {
        schema.views.push(view);
      } else {
        schemaMap.set(row.schema_name, {
          tables: [],
          views: [view],
        });
      }
    }

    return Array.from(schemaMap.entries()).map(([name, relations]) => ({
      name,
      tables: relations.tables,
      views: relations.views,
      tableStats: statsMap.get(name) ?? {},
    }));
  });
}

/** Register all connection-related IPC handlers. */
export function registerConnectionHandlers(): void {
  registerIpcHandler(ConnectionChannels.GET_ALL, () => {
    try {
      return { success: true, data: getAllConnections() };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  registerIpcHandler(ConnectionChannels.GET_BY_ID, (_event, rawId: unknown) => {
    try {
      const id = validateConnectionId(rawId);
      const connection = getConnectionById(id);
      if (!connection)
        return { success: false, error: "Connection not found." };
      return { success: true, data: connection };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  registerIpcHandler(ConnectionChannels.CREATE, (_event, rawInput: unknown) => {
    try {
      const input = validateConnectionInput(rawInput);
      const connection = createConnection(input);
      return { success: true, data: connection };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  registerIpcHandler(
    ConnectionChannels.UPDATE,
    async (_event, rawId: unknown, rawInput: unknown) => {
      try {
        const id = validateConnectionId(rawId);
        const input = validateConnectionInput(rawInput);
        // Save first: a request that lands while the old pool and tunnel
        // close must rebuild them from the new settings.
        const connection = updateConnection(id, input);
        await destroyPool(id);
        if (!connection)
          return { success: false, error: "Connection not found." };
        return { success: true, data: connection };
      } catch (err) {
        return { success: false, error: (err as Error).message };
      }
    },
  );

  registerIpcHandler(
    ConnectionChannels.DELETE,
    async (_event, rawId: unknown) => {
      try {
        const id = validateConnectionId(rawId);
        await destroyPool(id);
        const deleted = deleteConnection(id);
        if (!deleted) return { success: false, error: "Connection not found." };
        return { success: true, data: true };
      } catch (err) {
        return { success: false, error: (err as Error).message };
      }
    },
  );

  registerIpcHandler(
    ConnectionChannels.TOGGLE_FAVOURITE,
    (_event, rawId: unknown) => {
      try {
        const id = validateConnectionId(rawId);
        const connection = toggleFavourite(id);
        if (!connection)
          return { success: false, error: "Connection not found." };
        return { success: true, data: connection };
      } catch (err) {
        return { success: false, error: (err as Error).message };
      }
    },
  );

  registerIpcHandler(
    ConnectionChannels.TEST,
    async (_event, rawId: unknown) => {
      try {
        const id = validateConnectionId(rawId);
        const connection = getConnectionById(id);
        if (!connection)
          return { success: false, error: "Connection not found." };

        // The dedicated client is ended even when the probe query fails.
        await withDedicatedClient(id, (client) => client.query("SELECT 1"));

        return { success: true, data: true };
      } catch (err) {
        return { success: false, error: (err as Error).message };
      }
    },
  );

  registerIpcHandler(
    ConnectionChannels.GET_SCHEMA_TREE,
    async (_event, rawId: unknown, rawOptions?: unknown) => {
      try {
        const id = validateConnectionId(rawId);
        const options = validateSchemaTreeOptions(rawOptions);
        const schemas = await getSchemaTree(id, options);
        return { success: true, data: schemas };
      } catch (err) {
        return { success: false, error: (err as Error).message };
      }
    },
  );

  registerIpcHandler(
    ConnectionChannels.GET_SCHEMA_DIAGRAM,
    async (_event, rawParams: unknown) => {
      try {
        const params = validateSchemaDiagramParams(rawParams);
        const diagram = await getSchemaDiagram(params);
        return { success: true, data: diagram };
      } catch (err) {
        return { success: false, error: (err as Error).message };
      }
    },
  );

  registerIpcHandler(
    ConnectionChannels.SHOW_OPEN_FILE_DIALOG,
    async (event, rawOptions: unknown) => {
      try {
        const options = validateOpenDialogOptions(rawOptions);
        const dialogOptions: Electron.OpenDialogOptions = {
          title: options.title,
          defaultPath: options.defaultPath,
          filters: options.filters,
          properties: ["openFile"],
        };
        const win = BrowserWindow.fromWebContents(event.sender);
        const result = win
          ? await dialog.showOpenDialog(win, dialogOptions)
          : await dialog.showOpenDialog(dialogOptions);
        const filePath = result.filePaths[0];

        if (result.canceled || !filePath) {
          return { success: true, data: null };
        }

        return { success: true, data: filePath };
      } catch (err) {
        return { success: false, error: (err as Error).message };
      }
    },
  );
}
