import { describe, expect, it } from "vitest";
import { type IntegrationContext, NO_QUERY } from "./context";

export function registerForeignKeysTests(ctx: IntegrationContext) {
  // -----------------------------------------------------------------------
  // Foreign-key metadata + searchForeignKey
  // -----------------------------------------------------------------------

  describe("foreign-key metadata", () => {
    it("attaches a single-column FK ref to the child column with a label heuristic match", async () => {
      const { getRows } = await import("@/main/table-data-rows");
      const result = await getRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "orders",
        page: 1,
        pageSize: 1,
        query: NO_QUERY,
      });
      const userIdCol = result.columns.find((c) => c.name === "user_id");
      expect(userIdCol?.foreignKey).toEqual({
        schema: "app",
        table: "users",
        column: "id",
        labelColumn: "display_name",
        valuePgCast: "int4",
      });
    });

    it("returns labelColumn = null when no candidate matches the heuristic", async () => {
      const { getRows } = await import("@/main/table-data-rows");
      const result = await getRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "order_items",
        page: 1,
        pageSize: 1,
        query: NO_QUERY,
      });
      const fkCol = result.columns.find((c) => c.name === "order_id");
      expect(fkCol?.foreignKey).toEqual({
        schema: "app",
        table: "orders",
        column: "id",
        labelColumn: null,
        valuePgCast: "int4",
      });
    });

    it("does not attach FK metadata to the other columns of a child table", async () => {
      const { getRows } = await import("@/main/table-data-rows");
      const result = await getRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "orders",
        page: 1,
        pageSize: 1,
        query: NO_QUERY,
      });
      const columnsWithForeignKey = result.columns
        .filter((column) => column.foreignKey !== undefined)
        .map((column) => column.name);
      expect(columnsWithForeignKey).toEqual(["user_id"]);
    });
  });

  describe("searchForeignKey", () => {
    it("returns options with both value and label when a label column is set", async () => {
      const { searchForeignKey } = await import("@/main/table-data-fk");
      const result = await searchForeignKey({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        valueColumn: "id",
        labelColumn: "display_name",
        query: "",
        limit: 10,
      });
      expect(result.options.length).toBe(10);
      expect(result.options[0]).toMatchObject({
        value: expect.any(Number),
        label: expect.any(String),
      });
      expect(result.hasMore).toBe(true);
    });

    it("filters by label column substring when a query is provided", async () => {
      const { searchForeignKey } = await import("@/main/table-data-fk");
      const result = await searchForeignKey({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        valueColumn: "id",
        labelColumn: "display_name",
        query: "User 12",
        limit: 50,
      });
      // Matches: "User 12", "User 120", "User 121"... but seeds stop at 120,
      // so { 12, 120 } — only label-substring matches that include "User 12".
      const labels = result.options.map((o) => o.label);
      expect(labels).toEqual(expect.arrayContaining(["User 12", "User 120"]));
      for (const opt of result.options) {
        expect(String(opt.label)).toContain("User 12");
      }
    });

    it("also matches the value column as text when a label column is set", async () => {
      const { searchForeignKey } = await import("@/main/table-data-fk");
      // No status label contains "42", so only the id can match.
      const result = await searchForeignKey({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        valueColumn: "id",
        labelColumn: "status",
        query: "42",
        limit: 50,
      });
      expect(result.options.map((option) => option.value)).toEqual([42]);
    });

    it("returns label = null when no label column is provided", async () => {
      const { searchForeignKey } = await import("@/main/table-data-fk");
      const result = await searchForeignKey({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        valueColumn: "id",
        labelColumn: null,
        query: "",
        limit: 5,
      });
      expect(result.options.every((o) => o.label === null)).toBe(true);
      expect(result.options.length).toBe(5);
    });

    it("clamps limit to at most 200 and reports more rows", async () => {
      const { searchForeignKey } = await import("@/main/table-data-fk");
      const { withPoolClient } = await import("@/main/pg-utils");
      await withPoolClient(ctx.connectionId, async (client) => {
        await client.query("DROP TABLE IF EXISTS app.many_parents");
        await client.query(
          "CREATE TABLE app.many_parents AS SELECT g AS id FROM generate_series(1, 250) AS g",
        );
      });
      const result = await searchForeignKey({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "many_parents",
        valueColumn: "id",
        labelColumn: null,
        query: "",
        limit: 999_999,
      });
      expect(result.options).toHaveLength(200);
      expect(result.hasMore).toBe(true);
    });

    it("quotes the table name, so a hostile name is just a missing relation", async () => {
      const { searchForeignKey } = await import("@/main/table-data-fk");
      await expect(
        searchForeignKey({
          connectionId: ctx.connectionId,
          schema: "app",
          table: 'users"; DROP TABLE app.users; --',
          valueColumn: "id",
          labelColumn: null,
          query: "",
          limit: 5,
        }),
      ).rejects.toThrow(/relation .* does not exist/i);
    });
  });
}
