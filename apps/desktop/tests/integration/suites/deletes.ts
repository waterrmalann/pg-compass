import { describe, expect, it } from "vitest";
import {
  type IntegrationContext,
  NO_QUERY,
  resetInheritedPair,
  readInheritedPair,
  resetDeleteTarget,
  countDeleteTarget,
  resetNoKeyTable,
  readNoKeyTable,
} from "./context";

export function registerDeletesTests(ctx: IntegrationContext) {
  describe("deleteRow", () => {
    it("deletes exactly the row with the given primary key", async () => {
      await resetDeleteTarget(ctx.connectionId);
      const { deleteRow } = await import("@/main/table-data-write");

      await deleteRow({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "delete_target",
        pkColumns: ["id"],
        pkValues: [1],
      });

      expect(await countDeleteTarget(ctx.connectionId)).toBe(4);
      expect(await countDeleteTarget(ctx.connectionId, "id = 1")).toBe(0);
    });

    it("fails when no row has the primary key", async () => {
      await resetDeleteTarget(ctx.connectionId);
      const { deleteRow } = await import("@/main/table-data-write");

      await expect(
        deleteRow({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "delete_target",
          pkColumns: ["id"],
          pkValues: [999],
        }),
      ).rejects.toThrow(/row not found/i);
      expect(await countDeleteTarget(ctx.connectionId)).toBe(5);
    });

    it("rolls back a delete that matched more than one row", async () => {
      await resetInheritedPair(ctx.connectionId);
      const { deleteRow } = await import("@/main/table-data-write");

      await expect(
        deleteRow({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "inherit_parent",
          pkColumns: ["id"],
          pkValues: [1],
        }),
      ).rejects.toThrow(/unexpected row count \(2\)/i);
      expect(await readInheritedPair(ctx.connectionId)).toEqual([
        "original",
        "original",
      ]);
    });

    it("rejects deletes when read-only mode is on", async () => {
      await resetDeleteTarget(ctx.connectionId);
      const { deleteRow } = await import("@/main/table-data-write");
      const { updateSettings } = await import("@/main/settings-store");
      updateSettings({ general: { readOnlyMode: true } });

      try {
        await expect(
          deleteRow({
            connectionId: ctx.connectionId,
            schema: "app",
            table: "delete_target",
            pkColumns: ["id"],
            pkValues: [1],
          }),
        ).rejects.toThrow(/read-only/i);
      } finally {
        updateSettings({ general: { readOnlyMode: false } });
      }
      expect(await countDeleteTarget(ctx.connectionId)).toBe(5);
    });

    // Its one caller undoes an insert, and an insert into a table without
    // a primary key offers no Undo, so deleteRow never takes a location.
    it("refuses a table without a primary key and deletes nothing", async () => {
      await resetNoKeyTable(ctx.connectionId);
      const { deleteRow } = await import("@/main/table-data-write");

      await expect(
        deleteRow({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "no_key_rows",
          pkColumns: [],
          pkValues: [],
        }),
      ).rejects.toThrow(/no primary key/i);
      expect(await readNoKeyTable(ctx.connectionId)).toEqual([
        "solo:2",
        "twin:1",
        "twin:1",
      ]);
    });
  });

  describe("deleteRows", () => {
    it("rejects stacked statements in a data filter", async () => {
      await resetDeleteTarget(ctx.connectionId);
      const { getRows } = await import("@/main/table-data-rows");

      await expect(
        getRows({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "delete_target",
          page: 1,
          pageSize: 25,
          query: {
            ...NO_QUERY,
            filter: "TRUE; COMMIT; DROP TABLE app.delete_target; --",
          },
        }),
      ).rejects.toThrow();
      expect(await countDeleteTarget(ctx.connectionId)).toBe(5);
    });

    it("deletes rows matching the current filter and returns the deleted count", async () => {
      await resetDeleteTarget(ctx.connectionId);
      const { deleteRows } = await import("@/main/table-data-write");

      const result = await deleteRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "delete_target",
        filter: "category = 'old'",
      });

      expect(result.deletedCount).toBe(3);
      expect(await countDeleteTarget(ctx.connectionId)).toBe(2);
      expect(
        await countDeleteTarget(ctx.connectionId, "category = 'keep'"),
      ).toBe(2);
    });

    it("rejects function calls in a delete filter before touching rows", async () => {
      await resetDeleteTarget(ctx.connectionId);
      const { deleteRows } = await import("@/main/table-data-write");

      await expect(
        deleteRows({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "delete_target",
          filter: "category = 'old' AND pg_sleep(1) IS NULL",
        }),
      ).rejects.toThrow(/functions are not supported/i);
      expect(await countDeleteTarget(ctx.connectionId)).toBe(5);
    });

    it("returns zero when the current filter matches no rows", async () => {
      await resetDeleteTarget(ctx.connectionId);
      const { deleteRows } = await import("@/main/table-data-write");

      const result = await deleteRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "delete_target",
        filter: "category = 'missing'",
      });

      expect(result.deletedCount).toBe(0);
      expect(await countDeleteTarget(ctx.connectionId)).toBe(5);
    });

    it("rejects stacked statements in a delete filter", async () => {
      await resetDeleteTarget(ctx.connectionId);
      const { deleteRows } = await import("@/main/table-data-write");

      await expect(
        deleteRows({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "delete_target",
          filter: "TRUE; DROP TABLE app.delete_target; --",
        }),
      ).rejects.toThrow();
      expect(await countDeleteTarget(ctx.connectionId)).toBe(5);
    });

    it("pages rows in primary-key order after an update moves a row", async () => {
      await resetDeleteTarget(ctx.connectionId);
      const { withPoolClient } = await import("@/main/pg-utils");
      const { getRows } = await import("@/main/table-data-rows");
      // An UPDATE writes a new tuple version after the others, so an
      // unordered scan would no longer return id 1 first.
      await withPoolClient(ctx.connectionId, (client) =>
        client.query(
          "UPDATE app.delete_target SET category = category WHERE id = 1",
        ),
      );

      const rows = await getRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "delete_target",
        page: 1,
        pageSize: 25,
        query: NO_QUERY,
      });

      expect(rows.rows.map((row) => row.id)).toEqual([1, 2, 3, 4, 5]);
    });

    it("deletes all rows when no filter is provided", async () => {
      await resetDeleteTarget(ctx.connectionId);
      const { deleteRows } = await import("@/main/table-data-write");

      const result = await deleteRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "delete_target",
        filter: "",
      });

      expect(result.deletedCount).toBe(5);
      expect(await countDeleteTarget(ctx.connectionId)).toBe(0);
    });

    it("rejects deletes when read-only mode is on", async () => {
      await resetDeleteTarget(ctx.connectionId);
      const { deleteRows } = await import("@/main/table-data-write");
      const { updateSettings } = await import("@/main/settings-store");
      updateSettings({ general: { readOnlyMode: true } });

      try {
        await expect(
          deleteRows({
            connectionId: ctx.connectionId,
            schema: "app",
            table: "delete_target",
            filter: "category = 'old'",
          }),
        ).rejects.toThrow(/read-only/i);
      } finally {
        updateSettings({ general: { readOnlyMode: false } });
      }

      expect(await countDeleteTarget(ctx.connectionId)).toBe(5);
    });

    it("rolls back a delete that violates a foreign key and leaves the connection usable", async () => {
      const { deleteRows } = await import("@/main/table-data-write");
      const { withPoolClient } = await import("@/main/pg-utils");

      await expect(
        deleteRows({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          filter: "id = 1",
        }),
      ).rejects.toThrow(/foreign key/i);

      // The pool hands the same client back; an aborted transaction left on
      // it would fail this query.
      const remaining = await withPoolClient(
        ctx.connectionId,
        async (client) => {
          const result = await client.query<{ count: string }>(
            "SELECT count(*) AS count FROM app.users WHERE id = 1",
          );
          return Number.parseInt(result.rows[0]!.count, 10);
        },
      );
      expect(remaining).toBe(1);
    });
  });
}
