import { describe, expect, it, vi } from "vitest";
import { type IntegrationContext, NO_QUERY } from "./context";

export function registerRowsTests(ctx: IntegrationContext) {
  it("fetches paginated rows and query results", async () => {
    const { getRows, executeQuery } = await import("@/main/table-data-rows");

    const rows = await getRows({
      connectionId: ctx.connectionId,
      schema: "app",
      table: "users",
      page: 2,
      pageSize: 25,
      query: NO_QUERY,
    });
    expect(rows.totalCount).toBe(120);
    expect(rows.rows).toHaveLength(25);
    expect(
      rows.columns.find((column) => column.name === "display_name")?.isNullable,
    ).toBe(false);
    expect(
      rows.columns.find((column) => column.name === "profile_note")?.isNullable,
    ).toBe(true);

    const query = await executeQuery({
      connectionId: ctx.connectionId,
      queryId: "integration-query-1",
      sql: "SELECT id, email FROM app.users ORDER BY id LIMIT 10",
      page: 1,
      pageSize: 5,
    });
    expect(query.totalCount).toBe(10);
    expect(query.rows[0]).toMatchObject({ id: 1 });
  });

  it.runIf(ctx.label === "postgres")(
    "cancels only the targeted slow query and treats repeated cancellation as idempotent",
    async () => {
      const { cancelQuery, executeQuery } =
        await import("@/main/table-data-rows");
      const { withPoolClient } = await import("@/main/pg-utils");
      const queryId = "integration-slow-query";
      const running = executeQuery({
        connectionId: ctx.connectionId,
        queryId,
        sql: "SELECT pg_sleep(10)",
        page: 1,
        pageSize: 1,
      });
      const cancelled = expect(running).rejects.toThrow("Query cancelled.");

      // Wait until the sleep is running on its backend, so the cancel goes
      // through pg_cancel_backend rather than the not-yet-connected path.
      await vi.waitFor(
        async () => {
          const activity = await withPoolClient(ctx.connectionId, (client) =>
            client.query(
              `SELECT 1 FROM pg_stat_activity
                WHERE datname = current_database()
                  AND pid <> pg_backend_pid()
                  AND state = 'active'
                  AND query LIKE '%pg_sleep(10)%'`,
            ),
          );
          expect(activity.rowCount).toBe(1);
        },
        { timeout: 5_000, interval: 25 },
      );

      // A cancelled backend stops at once, so a repeat sent after the first
      // returns may already find the query gone. Sending both together
      // makes the repeat see the first cancel still in flight.
      const [first, repeated] = await Promise.all([
        cancelQuery(ctx.connectionId, queryId),
        cancelQuery(ctx.connectionId, queryId),
      ]);
      expect(first).toBe("cancel-requested");
      expect(repeated).toBe("cancel-requested");
      await cancelled;
      await expect(cancelQuery(ctx.connectionId, queryId)).resolves.toBe(
        "already-finished",
      );
    },
  );

  // -----------------------------------------------------------------------
  // primaryKey resolution
  // -----------------------------------------------------------------------

  describe("primaryKey resolution", () => {
    it("returns the primary-key columns for a real table", async () => {
      const { getRows } = await import("@/main/table-data-rows");
      const result = await getRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        page: 1,
        pageSize: 1,
        query: NO_QUERY,
      });
      expect(result.primaryKey).toEqual(["id"]);
    });

    it("returns the composite primary-key in declaration order", async () => {
      const { getRows } = await import("@/main/table-data-rows");
      const result = await getRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "order_items",
        page: 1,
        pageSize: 1,
        query: NO_QUERY,
      });
      expect(result.primaryKey).toEqual(["order_id", "line_number"]);
    });

    it("returns null for a table without a primary key", async () => {
      const { getRows } = await import("@/main/table-data-rows");
      const result = await getRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "notes",
        page: 1,
        pageSize: 1,
        query: NO_QUERY,
      });
      expect(result.primaryKey).toBeNull();
    });

    it("returns null for executeQuery results (no single source relation)", async () => {
      const { executeQuery } = await import("@/main/table-data-rows");
      const result = await executeQuery({
        connectionId: ctx.connectionId,
        queryId: "integration-query-2",
        sql: "SELECT id, email FROM app.users ORDER BY id LIMIT 10",
        page: 1,
        pageSize: 5,
      });
      expect(result.primaryKey).toBeNull();
    });
  });
}
