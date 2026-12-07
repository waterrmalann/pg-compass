import { expect, it } from "vitest";
import { type IntegrationContext, NO_QUERY } from "./context";

export function registerMetadataTests(ctx: IntegrationContext) {
  it("fetches structure, indexes, constraints, and types", async () => {
    const { getStructure, getIndexes, getConstraints, getTypes } =
      await import("@/main/table-data-meta");

    const structure = await getStructure({
      connectionId: ctx.connectionId,
      schema: "app",
      table: "users",
    });
    expect(structure.find((column) => column.name === "profile")?.udtName).toBe(
      "jsonb",
    );

    const indexes = await getIndexes({
      connectionId: ctx.connectionId,
      schema: "app",
      table: "orders",
    });
    expect(indexes.some((index) => index.name === "orders_user_id_idx")).toBe(
      true,
    );

    const constraints = await getConstraints({
      connectionId: ctx.connectionId,
      schema: "app",
      table: "orders",
    });
    expect(
      constraints.some((constraint) => constraint.type === "FOREIGN KEY"),
    ).toBe(true);

    const types = await getTypes({
      connectionId: ctx.connectionId,
      schema: "app",
      table: "users",
    });
    const enumType = types.find((type) => type.name === "user_role");
    expect(enumType).toMatchObject({
      schema: "app",
      kind: "ENUM",
      enumLabels: ["admin", "editor", "viewer"],
    });
    expect(enumType?.usedByColumns).toEqual([
      { name: "role", isArray: false },
      { name: "role_history", isArray: true },
    ]);

    const domainType = types.find((type) => type.name === "email_text");
    expect(domainType).toMatchObject({
      schema: "app",
      kind: "DOMAIN",
      domainBaseType: "text",
    });
    expect(domainType?.domainConstraints[0]).toContain("CHECK");

    const compositeType = types.find((type) => type.name === "mailing_address");
    expect(compositeType).toMatchObject({
      schema: "app",
      kind: "COMPOSITE",
    });
    expect(compositeType?.compositeAttributes.map((attr) => attr.name)).toEqual(
      ["street", "city", "postcode"],
    );
  });

  it("fetches triggers and toggles them safely", async () => {
    const { withPoolClient } = await import("@/main/pg-utils");
    await withPoolClient(ctx.connectionId, async (client) => {
      await client.query(`
        CREATE OR REPLACE FUNCTION app.users_updated_trigger_fn()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
          RETURN NEW;
        END
        $$;
      `);
      await client.query(`
        DROP TRIGGER IF EXISTS users_updated_trigger ON app.users;
        CREATE TRIGGER users_updated_trigger
        BEFORE UPDATE ON app.users
        FOR EACH ROW
        EXECUTE FUNCTION app.users_updated_trigger_fn();
      `);
    });

    const { getTriggers, toggleTrigger } =
      await import("@/main/table-data-meta");

    const triggers = await getTriggers({
      connectionId: ctx.connectionId,
      schema: "app",
      table: "users",
    });
    const trigger = triggers.find(
      (item) => item.name === "users_updated_trigger",
    );

    expect(trigger).toMatchObject({
      enabled: true,
      enabledMode: "ORIGIN",
      timing: "BEFORE",
      events: ["UPDATE"],
      functionName: "app.users_updated_trigger_fn",
    });

    const disabledTriggers = await toggleTrigger({
      connectionId: ctx.connectionId,
      schema: "app",
      table: "users",
      trigger: "users_updated_trigger",
      enabled: false,
    });
    expect(
      disabledTriggers.find((item) => item.name === "users_updated_trigger")
        ?.enabled,
    ).toBe(false);

    const enabledTriggers = await toggleTrigger({
      connectionId: ctx.connectionId,
      schema: "app",
      table: "users",
      trigger: "users_updated_trigger",
      enabled: true,
    });
    expect(
      enabledTriggers.find((item) => item.name === "users_updated_trigger")
        ?.enabled,
    ).toBe(true);
  });

  async function readTriggerEnabled(trigger: string): Promise<string> {
    const { withPoolClient } = await import("@/main/pg-utils");
    return withPoolClient(ctx.connectionId, async (client) => {
      const result = await client.query<{ tgenabled: string }>(
        "SELECT tgenabled FROM pg_trigger WHERE tgname = $1",
        [trigger],
      );
      return result.rows[0]!.tgenabled;
    });
  }

  it("refuses to toggle an internal foreign-key trigger", async () => {
    const { withPoolClient } = await import("@/main/pg-utils");
    const { toggleTrigger } = await import("@/main/table-data-meta");
    const internal = await withPoolClient(ctx.connectionId, async (client) => {
      const result = await client.query<{ tgname: string }>(
        `SELECT tgname FROM pg_trigger
         WHERE tgrelid = 'app.orders'::regclass AND tgisinternal
         ORDER BY tgname LIMIT 1`,
      );
      return result.rows[0]!.tgname;
    });

    await expect(
      toggleTrigger({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "orders",
        trigger: internal,
        enabled: false,
      }),
    ).rejects.toThrow(/trigger not found/i);
    expect(await readTriggerEnabled(internal)).toBe("O");
  });

  it("rejects trigger toggles when read-only mode is on", async () => {
    const { toggleTrigger } = await import("@/main/table-data-meta");
    const { updateSettings } = await import("@/main/settings-store");
    updateSettings({ general: { readOnlyMode: true } });
    try {
      await expect(
        toggleTrigger({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          trigger: "users_updated_trigger",
          enabled: false,
        }),
      ).rejects.toThrow(/read-only/i);
    } finally {
      updateSettings({ general: { readOnlyMode: false } });
    }
    expect(await readTriggerEnabled("users_updated_trigger")).toBe("O");
  });

  it("includes database views in the schema tree", async () => {
    const { getSchemaTree } = await import("@/main/connection-ipc");

    const schemas = await getSchemaTree(ctx.connectionId);
    const appSchema = schemas.find((schema) => schema.name === "app");

    expect(appSchema?.tables).toEqual(
      expect.arrayContaining(["users", "orders"]),
    );
    expect(appSchema?.views).toContainEqual({
      name: "active_users",
      definition: expect.stringContaining("FROM app.users"),
    });
  });

  it("estimates table sizes from the catalog, including TOAST and indexes", async () => {
    const { getSchemaTree } = await import("@/main/connection-ipc");
    const { withPoolClient } = await import("@/main/pg-utils");
    const sizeOf = async () => {
      const schemas = await getSchemaTree(ctx.connectionId);
      const app = schemas.find((schema) => schema.name === "app");
      return app?.tableStats?.size_probe;
    };
    await withPoolClient(ctx.connectionId, async (client) => {
      await client.query(
        "CREATE TABLE app.size_probe (id int, body text, label text)",
      );
      // Wide values are stored in the TOAST table.
      await client.query(
        "INSERT INTO app.size_probe SELECT g, repeat(md5(g::text), 400), 'x' || g FROM generate_series(1, 300) g",
      );
    });

    try {
      // Never vacuumed or analyzed: the catalog has no figures yet.
      expect(await sizeOf()).toEqual({
        estimatedRowCount: null,
        sizeOnDisk: null,
      });

      const actual = await withPoolClient(ctx.connectionId, async (client) => {
        await client.query(
          "CREATE INDEX size_probe_label ON app.size_probe (label)",
        );
        await client.query("VACUUM ANALYZE app.size_probe");
        // Main forks only: the estimate counts data pages, not the free
        // space and visibility maps.
        const { rows } = await client.query<{ size: string }>(`
          SELECT pg_size_pretty(sum(pg_relation_size(r))) AS size
          FROM (
            SELECT c.oid AS r FROM pg_class c
            WHERE c.oid = 'app.size_probe'::regclass
               OR c.oid = (SELECT reltoastrelid FROM pg_class
                           WHERE oid = 'app.size_probe'::regclass)
            UNION ALL
            SELECT x.indexrelid FROM pg_index x
            WHERE x.indrelid IN (
              'app.size_probe'::regclass,
              (SELECT reltoastrelid FROM pg_class
               WHERE oid = 'app.size_probe'::regclass)
            )
          ) relations
        `);
        return rows[0]!.size;
      });

      expect(await sizeOf()).toEqual({
        estimatedRowCount: 300,
        sizeOnDisk: actual,
      });
    } finally {
      await withPoolClient(ctx.connectionId, (client) =>
        client.query("DROP TABLE app.size_probe"),
      );
    }
  });

  it("fetches view data and metadata without edit primary-key state", async () => {
    const { getRows } = await import("@/main/table-data-rows");
    const { getStructure, getIndexes, getConstraints } =
      await import("@/main/table-data-meta");

    const rows = await getRows({
      connectionId: ctx.connectionId,
      schema: "app",
      table: "active_users",
      page: 1,
      pageSize: 10,
      query: NO_QUERY,
    });

    expect(rows.primaryKey).toBeNull();
    expect(rows.totalCount).toBeGreaterThan(0);
    expect(rows.columns.map((column) => column.name)).toEqual([
      "id",
      "email",
      "display_name",
    ]);

    const structure = await getStructure({
      connectionId: ctx.connectionId,
      schema: "app",
      table: "active_users",
    });
    expect(structure.map((column) => column.name)).toEqual([
      "id",
      "email",
      "display_name",
    ]);

    await expect(
      getIndexes({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "active_users",
      }),
    ).resolves.toEqual([]);
    await expect(
      getConstraints({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "active_users",
      }),
    ).resolves.toEqual([]);
  });
}
