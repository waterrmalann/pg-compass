import { describe, expect, it } from "vitest";
import { Client } from "pg";
import { hasColumn, hasExtension } from "../../support/capabilities";
import type { RowLocation, TableRowsResult } from "@/shared/types/table-data";
import {
  type IntegrationContext,
  INJECTION_COLUMN,
  NO_QUERY,
  resetInheritedPair,
  readInheritedPair,
  resetNoKeyTable,
  readNoKeyTable,
} from "./context";

export function registerUpdatesTests(ctx: IntegrationContext) {
  // -----------------------------------------------------------------------
  // updateCell — happy paths
  // -----------------------------------------------------------------------

  describe("updateCell", () => {
    it("updates a text column and returns the new row", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      const result = await updateCell({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        pkColumns: ["id"],
        pkValues: [1],
        column: "display_name",
        pgCast: "text",
        newValue: "Renamed User",
        setNull: false,
      });
      expect(result.row["display_name"]).toBe("Renamed User");
      expect(result.row["id"]).toBe(1);
    });

    it("updates an int4 column", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      const result = await updateCell({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        pkColumns: ["id"],
        pkValues: [2],
        column: "login_count",
        pgCast: "int4",
        newValue: 42,
        setNull: false,
      });
      expect(result.row["login_count"]).toBe(42);
    });

    it("updates a bool column", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      const result = await updateCell({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        pkColumns: ["id"],
        pkValues: [3],
        column: "is_verified",
        pgCast: "bool",
        newValue: true,
        setNull: false,
      });
      expect(result.row["is_verified"]).toBe(true);
    });

    it("updates a jsonb column with a nested object", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      const nested = { deep: { count: 9, tags: ["a", "b"] } };
      const result = await updateCell({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        pkColumns: ["id"],
        pkValues: [4],
        column: "profile",
        pgCast: "jsonb",
        newValue: JSON.stringify(nested),
        setNull: false,
      });
      expect(result.row["profile"]).toEqual(nested);
    });

    it("updates a text[] array column", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      const result = await updateCell({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        pkColumns: ["id"],
        pkValues: [5],
        column: "tags",
        pgCast: "_text",
        newValue: ["alpha", "beta"],
        setNull: false,
      });
      expect(result.row["tags"]).toEqual(["alpha", "beta"]);
    });

    it("updates a uuid column", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      const uuid = "11111111-2222-3333-4444-555555555555";
      const result = await updateCell({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        pkColumns: ["id"],
        pkValues: [6],
        column: "external_id",
        pgCast: "uuid",
        newValue: uuid,
        setNull: false,
      });
      expect(result.row["external_id"]).toBe(uuid);
    });

    it("updates a timestamptz column from an ISO string", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      const iso = "2026-01-15T12:30:00.000Z";
      const result = await updateCell({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        pkColumns: ["id"],
        pkValues: [7],
        column: "created_at",
        pgCast: "timestamptz",
        newValue: iso,
        setNull: false,
      });
      const returned = result.row["created_at"];
      // pg returns a JS Date for timestamptz
      expect(returned).toBeInstanceOf(Date);
      expect((returned as Date).toISOString()).toBe(iso);
    });

    it("updates a numeric column (sent as string to preserve precision)", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      const result = await updateCell({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        pkColumns: ["id"],
        pkValues: [8],
        column: "score",
        pgCast: "numeric",
        newValue: "12345.67",
        setNull: false,
      });
      expect(result.row["score"]).toBe("12345.67");
    });

    it("updates the row a composite primary key names, in key order", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      // (2, 1) also exists, so mixing up the key order would update it.
      const result = await updateCell({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "order_items",
        pkColumns: ["order_id", "line_number"],
        pkValues: [1, 2],
        column: "sku",
        pgCast: "text",
        newValue: "SKU-RENAMED",
        setNull: false,
      });
      expect(result.row).toMatchObject({
        order_id: 1,
        line_number: 2,
        sku: "SKU-RENAMED",
      });
    });

    it("sets a nullable column to NULL when setNull is true", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      const result = await updateCell({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        pkColumns: ["id"],
        pkValues: [9],
        column: "profile_note",
        pgCast: "text",
        newValue: "ignored",
        setNull: true,
      });
      expect(result.row["profile_note"]).toBeNull();
    });

    it("handles a column with special characters in its identifier", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      const result = await updateCell({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "injection_target",
        pkColumns: ["id"],
        pkValues: [1],
        column: INJECTION_COLUMN,
        pgCast: "text",
        newValue: "parameterised",
        setNull: false,
      });
      expect(result.row[INJECTION_COLUMN]).toBe("parameterised");
    });

    // PGlite serves a single session, so only a real server can show that
    // the update was committed rather than left open on a pooled client.
    it.runIf(ctx.label === "postgres")(
      "commits the update so other sessions see it",
      async () => {
        const { updateCell } = await import("@/main/table-data-write");
        await updateCell({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          pkColumns: ["id"],
          pkValues: [10],
          column: "display_name",
          pgCast: "text",
          newValue: "Committed",
          setNull: false,
        });

        const otherSession = new Client({
          connectionString: ctx.connectionUrl,
        });
        await otherSession.connect();
        try {
          const result = await otherSession.query<{ display_name: string }>(
            "SELECT display_name FROM app.users WHERE id = 10",
          );
          expect(result.rows[0]!.display_name).toBe("Committed");
        } finally {
          await otherSession.end();
        }
      },
    );
  });

  describe("updateCell failures", () => {
    it("rejects writes when read-only mode is on", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      const { updateSettings } = await import("@/main/settings-store");
      updateSettings({ general: { readOnlyMode: true } });

      try {
        await expect(
          updateCell({
            connectionId: ctx.connectionId,
            schema: "app",
            table: "users",
            pkColumns: ["id"],
            pkValues: [11],
            column: "display_name",
            pgCast: "text",
            newValue: "should-not-apply",
            setNull: false,
          }),
        ).rejects.toThrow(/read-only/i);
      } finally {
        updateSettings({ general: { readOnlyMode: false } });
      }
    });

    it("rejects when pkColumns is empty", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      await expect(
        updateCell({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "notes",
          pkColumns: [],
          pkValues: [],
          column: "body",
          pgCast: "text",
          newValue: "nope",
          setNull: false,
        }),
      ).rejects.toThrow(/primary key/i);
    });

    it("rejects when pkColumns and pkValues lengths differ", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      await expect(
        updateCell({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "order_items",
          pkColumns: ["order_id", "line_number"],
          pkValues: [1],
          column: "sku",
          pgCast: "text",
          newValue: "x",
          setNull: false,
        }),
      ).rejects.toThrow(/pk/i);
    });

    it("rejects a cast that is neither allow-listed nor a real enum", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      await expect(
        updateCell({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          pkColumns: ["id"],
          pkValues: [12],
          column: "display_name",
          pgCast: "unknown_type",
          newValue: "nope",
          setNull: false,
        }),
      ).rejects.toThrow(/unsupported or unsafe cast/i);
    });

    it("rejects a pgCast that contains SQL syntax", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      await expect(
        updateCell({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          pkColumns: ["id"],
          pkValues: [13],
          column: "display_name",
          pgCast: "text; DROP TABLE app.users; --",
          newValue: "nope",
          setNull: false,
        }),
      ).rejects.toThrow(/unsupported or unsafe cast/i);
    });

    it("errors when no row matches the primary key", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      await expect(
        updateCell({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          pkColumns: ["id"],
          pkValues: [999_999],
          column: "display_name",
          pgCast: "text",
          newValue: "nope",
          setNull: false,
        }),
      ).rejects.toThrow(/not found|no rows/i);
    });

    it("surfaces NOT NULL violations", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      await expect(
        updateCell({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          pkColumns: ["id"],
          pkValues: [14],
          column: "display_name",
          pgCast: "text",
          newValue: "anything",
          setNull: true,
        }),
      ).rejects.toThrow(/null|not-null|violates/i);
    });

    it("surfaces CHECK constraint violations", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      await expect(
        updateCell({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          pkColumns: ["id"],
          pkValues: [15],
          column: "status",
          pgCast: "text",
          newValue: "banana",
          setNull: false,
        }),
      ).rejects.toThrow(/check|constraint|violates/i);
    });

    it("surfaces FOREIGN KEY violations", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      await expect(
        updateCell({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "orders",
          pkColumns: ["id"],
          pkValues: [1],
          column: "user_id",
          pgCast: "int4",
          newValue: 999_999,
          setNull: false,
        }),
      ).rejects.toThrow(/foreign key|violates/i);
    });

    it("rolls back an update that matched more than one row", async () => {
      await resetInheritedPair(ctx.connectionId);
      const { updateCell } = await import("@/main/table-data-write");
      await expect(
        updateCell({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "inherit_parent",
          pkColumns: ["id"],
          pkValues: [1],
          column: "v",
          pgCast: "text",
          newValue: "changed",
          setNull: false,
        }),
      ).rejects.toThrow(/unexpected row count \(2\)/i);
      expect(await readInheritedPair(ctx.connectionId)).toEqual([
        "original",
        "original",
      ]);
    });
  });

  // -----------------------------------------------------------------------
  // Enum support — metadata + updateCell
  // -----------------------------------------------------------------------

  describe("enum columns", () => {
    it("returns enumLabels on the enum column and omits it on non-enum columns", async () => {
      const { getRows } = await import("@/main/table-data-rows");
      const result = await getRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        page: 1,
        pageSize: 1,
        query: NO_QUERY,
      });
      const roleCol = result.columns.find((c) => c.name === "role");
      expect(roleCol).toBeDefined();
      expect(roleCol?.enumLabels).toEqual(["admin", "editor", "viewer"]);
      expect(roleCol?.enumPgCast).toBe('"app"."user_role"');

      const statusCol = result.columns.find((c) => c.name === "status");
      expect(statusCol).toBeDefined();
      expect(statusCol?.enumLabels).toBeUndefined();
      expect(statusCol?.enumPgCast).toBeUndefined();
    });

    it("populates enumLabels on executeQuery results too", async () => {
      const { executeQuery } = await import("@/main/table-data-rows");
      const result = await executeQuery({
        connectionId: ctx.connectionId,
        queryId: "integration-query-3",
        sql: "SELECT id, role FROM app.users ORDER BY id LIMIT 5",
        page: 1,
        pageSize: 5,
      });
      const roleCol = result.columns.find((c) => c.name === "role");
      expect(roleCol?.enumLabels).toEqual(["admin", "editor", "viewer"]);
      expect(roleCol?.enumPgCast).toBe('"app"."user_role"');
    });

    it("updates an enum column using the schema-qualified enum pgCast", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      const result = await updateCell({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        pkColumns: ["id"],
        pkValues: [30],
        column: "role",
        pgCast: '"app"."user_role"',
        newValue: "admin",
        setNull: false,
      });
      expect(result.row["role"]).toBe("admin");
    });

    it("rejects a real enum named without the quoted, schema-qualified spelling", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      // Only the catalog's quoted spelling is ever interpolated into SQL.
      await expect(
        updateCell({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          pkColumns: ["id"],
          pkValues: [32],
          column: "role",
          pgCast: "app.user_role",
          newValue: "admin",
          setNull: false,
        }),
      ).rejects.toThrow(/unsupported or unsafe cast/i);
    });

    it("surfaces invalid-enum-value errors from Postgres", async () => {
      const { updateCell } = await import("@/main/table-data-write");
      await expect(
        updateCell({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          pkColumns: ["id"],
          pkValues: [33],
          column: "role",
          pgCast: '"app"."user_role"',
          newValue: "banana",
          setNull: false,
        }),
      ).rejects.toThrow(/invalid|enum/i);
    });
  });

  // -----------------------------------------------------------------------
  // Extension-gated updateCell cases (PostGIS, pgvector)
  // -----------------------------------------------------------------------

  describe("updateCell (extension-gated)", () => {
    it("updates a PostGIS geometry column from WKT", async (context) => {
      const postgis = await hasExtension(ctx.connectionId, "postgis");
      const hasLocation = await hasColumn(
        ctx.connectionId,
        "app",
        "users",
        "location",
      );
      if (!postgis || !hasLocation) context.skip();

      const { updateCell } = await import("@/main/table-data-write");
      const { withPoolClient } = await import("@/main/pg-utils");
      await updateCell({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        pkColumns: ["id"],
        pkValues: [20],
        column: "location",
        pgCast: "geometry",
        newValue: "SRID=4326;POINT(13.405 52.52)",
        setNull: false,
      });
      const stored = await withPoolClient(ctx.connectionId, (client) =>
        client.query<{ wkt: string; srid: number }>(
          "SELECT ST_AsText(location) AS wkt, ST_SRID(location) AS srid FROM app.users WHERE id = 20",
        ),
      );
      expect(stored.rows[0]).toEqual({
        wkt: "POINT(13.405 52.52)",
        srid: 4326,
      });
    });

    it("updates a pgvector column", async (context) => {
      const pgvector = await hasExtension(ctx.connectionId, "vector");
      const hasEmbedding = await hasColumn(
        ctx.connectionId,
        "app",
        "users",
        "embedding",
      );
      if (!pgvector || !hasEmbedding) context.skip();

      const { updateCell } = await import("@/main/table-data-write");
      const result = await updateCell({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        pkColumns: ["id"],
        pkValues: [21],
        column: "embedding",
        pgCast: "vector",
        newValue: "[0.1,0.2,0.3]",
        setNull: false,
      });
      expect(result.row["embedding"]).toBe("[0.1,0.2,0.3]");
    });
  });

  // -----------------------------------------------------------------------
  // updateRow — atomic multi-column UPDATE
  // -----------------------------------------------------------------------

  describe("updateRow", () => {
    it("applies multiple field changes in a single atomic UPDATE", async () => {
      const { updateRow } = await import("@/main/table-data-write");
      const result = await updateRow({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        pkColumns: ["id"],
        pkValues: [50],
        changes: [
          {
            column: "display_name",
            pgCast: "text",
            newValue: "Multi A",
            setNull: false,
          },
          {
            column: "login_count",
            pgCast: "int4",
            newValue: 77,
            setNull: false,
          },
        ],
      });
      expect(result.row["display_name"]).toBe("Multi A");
      expect(result.row["login_count"]).toBe(77);
      expect(result.row["id"]).toBe(50);
    });

    it("binds every value to its own column when setNull comes first", async () => {
      const { updateRow } = await import("@/main/table-data-write");
      const result = await updateRow({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        pkColumns: ["id"],
        pkValues: [51],
        changes: [
          {
            column: "profile_note",
            pgCast: "text",
            newValue: null,
            setNull: true,
          },
          {
            column: "display_name",
            pgCast: "text",
            newValue: "Mixed",
            setNull: false,
          },
          {
            column: "login_count",
            pgCast: "int4",
            newValue: 7,
            setNull: false,
          },
        ],
      });
      expect(result.row).toMatchObject({
        id: 51,
        profile_note: null,
        display_name: "Mixed",
        login_count: 7,
      });
    });

    it("rolls back ALL changes when one column fails (CHECK violation)", async () => {
      const { updateRow } = await import("@/main/table-data-write");
      const { withPoolClient } = await import("@/main/pg-utils");

      const before = await withPoolClient(ctx.connectionId, async (c) => {
        const r = await c.query(
          "SELECT display_name FROM app.users WHERE id = 52",
        );
        return r.rows[0]!.display_name as string;
      });

      await expect(
        updateRow({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          pkColumns: ["id"],
          pkValues: [52],
          changes: [
            {
              column: "display_name",
              pgCast: "text",
              newValue: "Should Not Land",
              setNull: false,
            },
            {
              column: "status",
              pgCast: "text",
              newValue: "banana",
              setNull: false,
            },
          ],
        }),
      ).rejects.toThrow(/check|constraint|violates/i);

      const after = await withPoolClient(ctx.connectionId, async (c) => {
        const r = await c.query(
          "SELECT display_name FROM app.users WHERE id = 52",
        );
        return r.rows[0]!.display_name as string;
      });
      expect(after).toBe(before);
    });

    it("updates the row a composite primary key names, in key order", async () => {
      const { updateRow } = await import("@/main/table-data-write");
      // (1, 2) also exists, so mixing up the key order would update it.
      const result = await updateRow({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "order_items",
        pkColumns: ["order_id", "line_number"],
        pkValues: [2, 1],
        changes: [
          {
            column: "sku",
            pgCast: "text",
            newValue: "SKU-MULTI",
            setNull: false,
          },
        ],
      });
      expect(result.row).toMatchObject({
        order_id: 2,
        line_number: 1,
        sku: "SKU-MULTI",
      });
    });

    it("rejects when read-only mode is on", async () => {
      const { updateRow } = await import("@/main/table-data-write");
      const { updateSettings } = await import("@/main/settings-store");
      updateSettings({ general: { readOnlyMode: true } });
      try {
        await expect(
          updateRow({
            connectionId: ctx.connectionId,
            schema: "app",
            table: "users",
            pkColumns: ["id"],
            pkValues: [53],
            changes: [
              {
                column: "display_name",
                pgCast: "text",
                newValue: "x",
                setNull: false,
              },
            ],
          }),
        ).rejects.toThrow(/read-only/i);
      } finally {
        updateSettings({ general: { readOnlyMode: false } });
      }
    });

    it("rejects when pkColumns is empty", async () => {
      const { updateRow } = await import("@/main/table-data-write");
      await expect(
        updateRow({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "notes",
          pkColumns: [],
          pkValues: [],
          changes: [
            { column: "body", pgCast: "text", newValue: "x", setNull: false },
          ],
        }),
      ).rejects.toThrow(/primary key/i);
    });

    it("rejects an empty changes array", async () => {
      const { updateRow } = await import("@/main/table-data-write");
      await expect(
        updateRow({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          pkColumns: ["id"],
          pkValues: [54],
          changes: [],
        }),
      ).rejects.toThrow(/no changes/i);
    });

    it("rejects duplicate columns in the changes array", async () => {
      const { updateRow } = await import("@/main/table-data-write");
      await expect(
        updateRow({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          pkColumns: ["id"],
          pkValues: [55],
          changes: [
            {
              column: "display_name",
              pgCast: "text",
              newValue: "a",
              setNull: false,
            },
            {
              column: "display_name",
              pgCast: "text",
              newValue: "b",
              setNull: false,
            },
          ],
        }),
      ).rejects.toThrow(/duplicate/i);
    });

    it("rejects an unknown pgCast in any change", async () => {
      const { updateRow } = await import("@/main/table-data-write");
      await expect(
        updateRow({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          pkColumns: ["id"],
          pkValues: [56],
          changes: [
            {
              column: "display_name",
              pgCast: "text",
              newValue: "ok",
              setNull: false,
            },
            {
              column: "login_count",
              pgCast: "totally_made_up",
              newValue: 1,
              setNull: false,
            },
          ],
        }),
      ).rejects.toThrow(/cast/i);
    });

    it("rejects when pkColumns and pkValues lengths differ", async () => {
      const { updateRow } = await import("@/main/table-data-write");
      await expect(
        updateRow({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "order_items",
          pkColumns: ["order_id", "line_number"],
          pkValues: [1],
          changes: [
            { column: "sku", pgCast: "text", newValue: "x", setNull: false },
          ],
        }),
      ).rejects.toThrow(/pk/i);
    });

    it("errors when no row matches the primary key", async () => {
      const { updateRow } = await import("@/main/table-data-write");
      await expect(
        updateRow({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          pkColumns: ["id"],
          pkValues: [999_999],
          changes: [
            {
              column: "display_name",
              pgCast: "text",
              newValue: "x",
              setNull: false,
            },
          ],
        }),
      ).rejects.toThrow(/not found|no rows/i);
    });

    it("rolls back an update that matched more than one row", async () => {
      await resetInheritedPair(ctx.connectionId);
      const { updateRow } = await import("@/main/table-data-write");
      await expect(
        updateRow({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "inherit_parent",
          pkColumns: ["id"],
          pkValues: [1],
          changes: [
            {
              column: "v",
              pgCast: "text",
              newValue: "changed",
              setNull: false,
            },
          ],
        }),
      ).rejects.toThrow(/unexpected row count \(2\)/i);
      expect(await readInheritedPair(ctx.connectionId)).toEqual([
        "original",
        "original",
      ]);
    });

    it("handles a column with special characters in its identifier", async () => {
      const { updateRow } = await import("@/main/table-data-write");
      const result = await updateRow({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "injection_target",
        pkColumns: ["id"],
        pkValues: [3],
        changes: [
          {
            column: INJECTION_COLUMN,
            pgCast: "text",
            newValue: "atomic",
            setNull: false,
          },
        ],
      });
      expect(result.row[INJECTION_COLUMN]).toBe("atomic");
    });
  });

  // -----------------------------------------------------------------------
  // Tables without a primary key: rows found by location (ctid + hash)
  // -----------------------------------------------------------------------

  describe("tables without a primary key", () => {
    async function loadNoKeyRows(table = "no_key_rows") {
      const { getRows } = await import("@/main/table-data-rows");
      return getRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table,
        page: 1,
        pageSize: 50,
        query: NO_QUERY,
      });
    }

    async function runSql(sql: string): Promise<void> {
      const { withPoolClient } = await import("@/main/pg-utils");
      await withPoolClient(ctx.connectionId, async (client) => {
        await client.query(sql);
      });
    }

    /** The location of the `index`-th row whose label is `label`. */
    function locationOf(
      result: TableRowsResult,
      label: string,
      index = 0,
    ): RowLocation {
      const matches = result.rows
        .map((row, rowIndex) => ({ row, rowIndex }))
        .filter(({ row }) => row["label"] === label);
      const match = matches[index];
      if (!match) throw new Error(`No row ${String(index)} labelled ${label}`);
      return result.rowLocations![match.rowIndex]!;
    }

    it("returns one location per row, kept out of the row data", async () => {
      await resetNoKeyTable(ctx.connectionId);
      const result = await loadNoKeyRows();

      expect(result.primaryKey).toBeNull();
      expect(result.columns.map((column) => column.name)).toEqual([
        "label",
        "qty",
      ]);
      for (const row of result.rows) {
        expect(Object.keys(row)).toEqual(["label", "qty"]);
      }
      expect(result.rowLocations).toHaveLength(3);
      for (const location of result.rowLocations!) {
        expect(location.ctid).toMatch(/^\(\d+,\d+\)$/);
        expect(location.rowHash).toMatch(/^[0-9a-f]{64}$/);
      }
      // Identical rows hash alike; only their locations tell them apart.
      const first = locationOf(result, "twin", 0);
      const second = locationOf(result, "twin", 1);
      expect(first.rowHash).toBe(second.rowHash);
      expect(first.ctid).not.toBe(second.ctid);
      expect(locationOf(result, "solo").rowHash).not.toBe(first.rowHash);
    });

    it("edits exactly one of two identical rows", async () => {
      await resetNoKeyTable(ctx.connectionId);
      const loaded = await loadNoKeyRows();
      const twin = locationOf(loaded, "twin", 0);
      const { updateCell } = await import("@/main/table-data-write");

      const result = await updateCell({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "no_key_rows",
        pkColumns: [],
        pkValues: [],
        rowLocation: twin,
        column: "qty",
        pgCast: "int4",
        newValue: 7,
        setNull: false,
      });

      expect(result.row).toEqual({ label: "twin", qty: 7 });
      // An UPDATE writes a new row version, so the row has moved.
      expect(result.rowLocation!.ctid).not.toBe(twin.ctid);
      expect(result.rowLocation!.rowHash).not.toBe(twin.rowHash);
      expect(await readNoKeyTable(ctx.connectionId)).toEqual([
        "solo:2",
        "twin:1",
        "twin:7",
      ]);
    });

    it("edits the same row twice using the location each save returns", async () => {
      await resetNoKeyTable(ctx.connectionId);
      const loaded = await loadNoKeyRows();
      const solo = locationOf(loaded, "solo");
      const { updateCell, updateRow } = await import("@/main/table-data-write");

      const first = await updateCell({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "no_key_rows",
        pkColumns: [],
        pkValues: [],
        rowLocation: solo,
        column: "qty",
        pgCast: "int4",
        newValue: 3,
        setNull: false,
      });
      const second = await updateRow({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "no_key_rows",
        pkColumns: [],
        pkValues: [],
        rowLocation: first.rowLocation!,
        changes: [
          {
            column: "label",
            pgCast: "text",
            newValue: "alone",
            setNull: false,
          },
          { column: "qty", pgCast: "int4", newValue: null, setNull: true },
        ],
      });

      expect(second.row).toEqual({ label: "alone", qty: null });
      expect(second.rowLocation!.ctid).not.toBe(first.rowLocation!.ctid);
      expect(await readNoKeyTable(ctx.connectionId)).toEqual([
        "alone:null",
        "twin:1",
        "twin:1",
      ]);
      // The location from before the first save no longer finds the row.
      await expect(
        updateCell({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "no_key_rows",
          pkColumns: [],
          pkValues: [],
          rowLocation: solo,
          column: "qty",
          pgCast: "int4",
          newValue: 9,
          setNull: false,
        }),
      ).rejects.toThrow(/changed, moved or deleted.*refresh/i);
      expect(await readNoKeyTable(ctx.connectionId)).toEqual([
        "alone:null",
        "twin:1",
        "twin:1",
      ]);
    });

    it("refuses a row changed elsewhere since it was loaded", async () => {
      await resetNoKeyTable(ctx.connectionId);
      const loaded = await loadNoKeyRows();
      const solo = locationOf(loaded, "solo");
      await runSql("UPDATE app.no_key_rows SET qty = 5 WHERE label = 'solo'");
      const { updateRow } = await import("@/main/table-data-write");

      await expect(
        updateRow({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "no_key_rows",
          pkColumns: [],
          pkValues: [],
          rowLocation: solo,
          changes: [
            { column: "qty", pgCast: "int4", newValue: 8, setNull: false },
          ],
        }),
      ).rejects.toThrow(/changed, moved or deleted.*refresh/i);
      expect(await readNoKeyTable(ctx.connectionId)).toEqual([
        "solo:5",
        "twin:1",
        "twin:1",
      ]);
    });

    it("refuses a location that now holds a different row", async () => {
      await resetNoKeyTable(ctx.connectionId);
      const loaded = await loadNoKeyRows();
      const firstTwin = locationOf(loaded, "twin", 0);
      // A rewritten table (VACUUM FULL, TRUNCATE, CLUSTER) numbers its rows
      // afresh, so another row can take the loaded row's slot. TRUNCATE
      // makes that deterministic: VACUUM FULL keeps dead rows an open
      // snapshot can still see, so where rows land depends on the server.
      await runSql("TRUNCATE app.no_key_rows");
      await runSql("INSERT INTO app.no_key_rows VALUES ('intruder', 9)");
      const { withPoolClient } = await import("@/main/pg-utils");
      const intruderCtid = await withPoolClient(
        ctx.connectionId,
        async (client) => {
          const result = await client.query<{ ctid: string }>(
            "SELECT ctid::text AS ctid FROM app.no_key_rows",
          );
          return result.rows[0]!.ctid;
        },
      );
      expect(intruderCtid).toBe(firstTwin.ctid);
      const { updateCell } = await import("@/main/table-data-write");

      await expect(
        updateCell({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "no_key_rows",
          pkColumns: [],
          pkValues: [],
          rowLocation: firstTwin,
          column: "qty",
          pgCast: "int4",
          newValue: 99,
          setNull: false,
        }),
      ).rejects.toThrow(/changed, moved or deleted.*refresh/i);
      expect(await readNoKeyTable(ctx.connectionId)).toEqual(["intruder:9"]);
    });

    it("refuses location writes in read-only mode", async () => {
      await resetNoKeyTable(ctx.connectionId);
      const loaded = await loadNoKeyRows();
      const solo = locationOf(loaded, "solo");
      const { updateCell, updateRow } = await import("@/main/table-data-write");
      const { updateSettings } = await import("@/main/settings-store");
      updateSettings({ general: { readOnlyMode: true } });

      try {
        await expect(
          updateCell({
            connectionId: ctx.connectionId,
            schema: "app",
            table: "no_key_rows",
            pkColumns: [],
            pkValues: [],
            rowLocation: solo,
            column: "qty",
            pgCast: "int4",
            newValue: 4,
            setNull: false,
          }),
        ).rejects.toThrow(/read-only/i);
        await expect(
          updateRow({
            connectionId: ctx.connectionId,
            schema: "app",
            table: "no_key_rows",
            pkColumns: [],
            pkValues: [],
            rowLocation: solo,
            changes: [
              { column: "qty", pgCast: "int4", newValue: 4, setNull: false },
            ],
          }),
        ).rejects.toThrow(/read-only/i);
      } finally {
        updateSettings({ general: { readOnlyMode: false } });
      }
      expect(await readNoKeyTable(ctx.connectionId)).toEqual([
        "solo:2",
        "twin:1",
        "twin:1",
      ]);
    });

    it("keeps views read-only", async () => {
      const result = await loadNoKeyRows("active_users");
      expect(result.primaryKey).toBeNull();
      expect(result.rowLocations).toBeUndefined();

      // A location made up by a caller is refused before the view is written.
      const { updateCell } = await import("@/main/table-data-write");
      await expect(
        updateCell({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "active_users",
          pkColumns: [],
          pkValues: [],
          rowLocation: { ctid: "(0,1)", rowHash: "0".repeat(64) },
          column: "display_name",
          pgCast: "text",
          newValue: "nope",
          setNull: false,
        }),
      ).rejects.toThrow(/only ordinary tables/i);
    });

    it("gives no locations for partitioned or inheritance parents, or projections", async () => {
      await runSql("DROP TABLE IF EXISTS app.no_key_parted");
      await runSql(
        "CREATE TABLE app.no_key_parted (label TEXT, qty INT) PARTITION BY LIST (label)",
      );
      await runSql(
        "CREATE TABLE app.no_key_parted_a PARTITION OF app.no_key_parted FOR VALUES IN ('a')",
      );
      await runSql("INSERT INTO app.no_key_parted VALUES ('a', 1)");
      await runSql("DROP TABLE IF EXISTS app.no_key_parent CASCADE");
      await runSql("CREATE TABLE app.no_key_parent (label TEXT, qty INT)");
      await runSql(
        "CREATE TABLE app.no_key_child () INHERITS (app.no_key_parent)",
      );
      await runSql("INSERT INTO app.no_key_child VALUES ('child', 1)");

      // Every heap numbers its own rows, so a parent's ctid is ambiguous.
      expect((await loadNoKeyRows("no_key_parted")).rowLocations).toBe(
        undefined,
      );
      expect((await loadNoKeyRows("no_key_parent")).rowLocations).toBe(
        undefined,
      );
      // A partition is an ordinary table of its own.
      expect(
        (await loadNoKeyRows("no_key_parted_a")).rowLocations,
      ).toHaveLength(1);
      // A location made up by a caller is refused on the parent.
      const { updateCell } = await import("@/main/table-data-write");
      await expect(
        updateCell({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "no_key_parted",
          pkColumns: [],
          pkValues: [],
          rowLocation: { ctid: "(0,1)", rowHash: "0".repeat(64) },
          column: "qty",
          pgCast: "int4",
          newValue: 2,
          setNull: false,
        }),
      ).rejects.toThrow(/only ordinary tables/i);

      await resetNoKeyTable(ctx.connectionId);
      const { getRows } = await import("@/main/table-data-rows");
      const projected = await getRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "no_key_rows",
        page: 1,
        pageSize: 50,
        query: { ...NO_QUERY, projection: "label" },
      });
      expect(projected.rowLocations).toBeUndefined();
    });

    it("rejects a primary key and a location together", async () => {
      await resetNoKeyTable(ctx.connectionId);
      const loaded = await loadNoKeyRows();
      const { updateCell } = await import("@/main/table-data-write");
      await expect(
        updateCell({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "no_key_rows",
          pkColumns: ["label"],
          pkValues: ["solo"],
          rowLocation: locationOf(loaded, "solo"),
          column: "qty",
          pgCast: "int4",
          newValue: 4,
          setNull: false,
        }),
      ).rejects.toThrow(/not both/i);
    });
  });
}
