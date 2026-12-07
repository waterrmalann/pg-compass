import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { WebContents } from "electron";
import { createTempDir } from "../../support/store";
import { type IntegrationContext } from "./context";

export function registerInsertsTests(ctx: IntegrationContext) {
  // -----------------------------------------------------------------------
  // insertRow
  // -----------------------------------------------------------------------

  describe("insertRow", () => {
    async function countRows(schema: string, table: string): Promise<number> {
      const { withPoolClient } = await import("@/main/pg-utils");
      const { quoteIdent } = await import("@/main/pg-utils");
      return withPoolClient(ctx.connectionId, async (c) => {
        const r = await c.query<{ count: string }>(
          `SELECT count(*) AS count FROM ${quoteIdent(schema)}.${quoteIdent(table)}`,
        );
        return Number.parseInt(r.rows[0]!.count, 10);
      });
    }

    it("inserts a row and returns it via RETURNING *", async () => {
      const { insertRow } = await import("@/main/table-data-write");
      const before = await countRows("app", "notes");
      const result = await insertRow({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "notes",
        changes: [
          {
            column: "body",
            pgCast: "text",
            newValue: "integration insert",
            setNull: false,
          },
        ],
      });
      expect(result.row["body"]).toBe("integration insert");
      expect(result.row["created_at"]).toBeDefined();
      expect(await countRows("app", "notes")).toBe(before + 1);
    });

    it("omits untouched columns so defaults and serials apply", async () => {
      const { insertRow } = await import("@/main/table-data-write");
      const result = await insertRow({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        changes: [
          {
            column: "email",
            pgCast: "text",
            newValue: "insert-defaults@example.com",
            setNull: false,
          },
          {
            column: "display_name",
            pgCast: "text",
            newValue: "Inserted User",
            setNull: false,
          },
        ],
      });
      expect(typeof result.row["id"]).toBe("number");
      expect(result.row["status"]).toBe("active"); // column default
      expect(result.row["role"]).toBe("viewer"); // column default
    });

    it("binds every value to its own column around a NULL", async () => {
      const { insertRow } = await import("@/main/table-data-write");
      const result = await insertRow({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        changes: [
          {
            column: "email",
            pgCast: "text",
            newValue: "insert-around-null@example.com",
            setNull: false,
          },
          {
            column: "profile_note",
            pgCast: "text",
            newValue: null,
            setNull: true,
          },
          {
            column: "display_name",
            pgCast: "text",
            newValue: "Around Null",
            setNull: false,
          },
        ],
      });
      expect(result.row).toMatchObject({
        email: "insert-around-null@example.com",
        profile_note: null,
        display_name: "Around Null",
      });
    });

    it("emits DEFAULT VALUES for an empty change set (surfaces NOT NULL)", async () => {
      const { insertRow } = await import("@/main/table-data-write");
      // app.notes.body is NOT NULL without a default, so DEFAULT VALUES must
      // reach Postgres and fail there — proving the branch runs.
      await expect(
        insertRow({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "notes",
          changes: [],
        }),
      ).rejects.toThrow(/null|violates/i);
    });

    it("rejects a duplicate column in the change set", async () => {
      const { insertRow } = await import("@/main/table-data-write");
      await expect(
        insertRow({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "notes",
          changes: [
            { column: "body", pgCast: "text", newValue: "a", setNull: false },
            { column: "body", pgCast: "text", newValue: "b", setNull: false },
          ],
        }),
      ).rejects.toThrow(/duplicate/i);
    });

    it("rejects inserts when read-only mode is on", async () => {
      const { insertRow } = await import("@/main/table-data-write");
      const { updateSettings } = await import("@/main/settings-store");
      updateSettings({ general: { readOnlyMode: true } });
      try {
        await expect(
          insertRow({
            connectionId: ctx.connectionId,
            schema: "app",
            table: "notes",
            changes: [
              {
                column: "body",
                pgCast: "text",
                newValue: "nope",
                setNull: false,
              },
            ],
          }),
        ).rejects.toThrow(/read-only/i);
      } finally {
        updateSettings({ general: { readOnlyMode: false } });
      }
    });

    it("surfaces a UNIQUE violation", async () => {
      const { insertRow } = await import("@/main/table-data-write");
      await insertRow({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        changes: [
          {
            column: "email",
            pgCast: "text",
            newValue: "dup-insert@example.com",
            setNull: false,
          },
          {
            column: "display_name",
            pgCast: "text",
            newValue: "First",
            setNull: false,
          },
        ],
      });
      await expect(
        insertRow({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          changes: [
            {
              column: "email",
              pgCast: "text",
              newValue: "dup-insert@example.com",
              setNull: false,
            },
            {
              column: "display_name",
              pgCast: "text",
              newValue: "Second",
              setNull: false,
            },
          ],
        }),
      ).rejects.toThrow(/unique|duplicate key|violates/i);
    });

    it("quotes a hostile column name and leaves the table intact", async () => {
      const { insertRow } = await import("@/main/table-data-write");
      const before = await countRows("app", "injection_target");
      const result = await insertRow({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "injection_target",
        changes: [
          {
            column: 'evil"col; DROP TABLE x; --',
            pgCast: "text",
            newValue: "safe-value",
            setNull: false,
          },
        ],
      });
      expect(result.row['evil"col; DROP TABLE x; --']).toBe("safe-value");
      expect(await countRows("app", "injection_target")).toBe(before + 1);
    });
  });

  // -----------------------------------------------------------------------
  // Write paths against quoted, mixed-case identifiers
  // -----------------------------------------------------------------------

  it("writes to a mixed-case schema, table and key column", async () => {
    const { withPoolClient } = await import("@/main/pg-utils");
    const { insertRow, updateCell, updateRow, deleteRows } =
      await import("@/main/table-data-write");
    const { importData } = await import("@/main/table-data-import");
    const target = {
      connectionId: ctx.connectionId,
      schema: "Write Case",
      table: "MixedCase",
    };
    await withPoolClient(ctx.connectionId, async (client) => {
      await client.query('DROP SCHEMA IF EXISTS "Write Case" CASCADE');
      await client.query('CREATE SCHEMA "Write Case"');
      await client.query(
        'CREATE TABLE "Write Case"."MixedCase" ("Id" INT PRIMARY KEY, "Label" TEXT NOT NULL)',
      );
    });

    await insertRow({
      ...target,
      changes: [
        { column: "Id", pgCast: "int4", newValue: 1, setNull: false },
        { column: "Label", pgCast: "text", newValue: "new", setNull: false },
      ],
    });
    const importPath = path.join(
      createTempDir("pg-compass-mixed-case-"),
      "rows.csv",
    );
    fs.writeFileSync(importPath, "Id,Label\n2,imported\n3,doomed\n");
    await importData(
      {
        ...target,
        filePath: importPath,
        format: "csv",
        operationId: "mixed-case",
      },
      { send: () => undefined } as unknown as WebContents,
    );
    await updateCell({
      ...target,
      pkColumns: ["Id"],
      pkValues: [1],
      column: "Label",
      pgCast: "text",
      newValue: "cell",
      setNull: false,
    });
    await updateRow({
      ...target,
      pkColumns: ["Id"],
      pkValues: [2],
      changes: [
        { column: "Label", pgCast: "text", newValue: "row", setNull: false },
      ],
    });
    const deleted = await deleteRows({ ...target, filter: '"Id" = 3' });

    expect(deleted.deletedCount).toBe(1);
    const rows = await withPoolClient(ctx.connectionId, async (client) => {
      const result = await client.query<{ Id: number; Label: string }>(
        'SELECT "Id", "Label" FROM "Write Case"."MixedCase" ORDER BY "Id"',
      );
      return result.rows;
    });
    expect(rows).toEqual([
      { Id: 1, Label: "cell" },
      { Id: 2, Label: "row" },
    ]);
  });
}
