import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APP_SETTINGS } from "@/shared/types/settings";
import { type IntegrationContext, NO_QUERY } from "./context";

const DEFAULT_TIMEOUT = DEFAULT_APP_SETTINGS.general.queryTimeoutSeconds;

async function setQueryTimeout(seconds: number): Promise<void> {
  const { updateSettings } = await import("@/main/settings-store");
  updateSettings({ general: { queryTimeoutSeconds: seconds } });
}

/** Terminate every other client backend connected to the test database. */
async function terminateOtherBackends(connectionId: string): Promise<number> {
  const { withDedicatedClient } = await import("@/main/pg-utils");
  return withDedicatedClient(connectionId, async (client) => {
    const result = await client.query(
      `SELECT pg_terminate_backend(pid)
         FROM pg_stat_activity
        WHERE datname = current_database()
          AND backend_type = 'client backend'
          AND pid <> pg_backend_pid()`,
    );
    return result.rowCount ?? 0;
  });
}

export function registerConnectionResilienceTests(ctx: IntegrationContext) {
  // Postgres-only: PGlite serves a single backend and has no
  // pg_terminate_backend or working statement timeout.
  describe.runIf(ctx.label === "postgres")("connection resilience", () => {
    const uncaught: unknown[] = [];
    const recordUncaught = (err: unknown) => {
      uncaught.push(err);
    };

    beforeEach(() => {
      uncaught.length = 0;
      process.on("uncaughtException", recordUncaught);
    });

    afterEach(() => {
      process.removeListener("uncaughtException", recordUncaught);
      vi.restoreAllMocks();
    });

    it("survives an idle pooled backend being terminated and reconnects on the next query", async () => {
      const { withPoolClient } = await import("@/main/pg-utils");
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);

      // Make sure the pool holds an idle client.
      await withPoolClient(ctx.connectionId, (client) =>
        client.query("SELECT 1"),
      );
      expect(await terminateOtherBackends(ctx.connectionId)).toBeGreaterThan(0);

      // The idle client's socket closes; the pool's listener logs it.
      await vi.waitFor(
        () => {
          const logged = consoleError.mock.calls.flat().join(" ");
          expect(logged).toContain("idle connection lost");
        },
        { timeout: 5_000, interval: 25 },
      );

      const result = await withPoolClient(ctx.connectionId, (client) =>
        client.query<{ ok: number }>("SELECT 1 AS ok"),
      );
      expect(result.rows[0]?.ok).toBe(1);
      expect(uncaught).toEqual([]);
    });

    it("survives the backend of a running query being terminated", async () => {
      const { executeQuery } = await import("@/main/table-data-rows");
      const { withPoolClient } = await import("@/main/pg-utils");
      vi.spyOn(console, "error").mockImplementation(() => undefined);

      const running = executeQuery({
        connectionId: ctx.connectionId,
        queryId: "integration-terminated-query",
        sql: "SELECT pg_sleep(10)",
        page: 1,
        pageSize: 1,
      });
      const failed = expect(running).rejects.toThrow(/terminat/i);

      await vi.waitFor(
        async () => {
          const { withDedicatedClient } = await import("@/main/pg-utils");
          const activity = await withDedicatedClient(
            ctx.connectionId,
            (client) =>
              client.query(
                `SELECT 1 FROM pg_stat_activity
                  WHERE datname = current_database()
                    AND state = 'active'
                    AND query LIKE '%pg_sleep(10)%'
                    AND pid <> pg_backend_pid()`,
              ),
          );
          expect(activity.rowCount).toBe(1);
        },
        { timeout: 5_000, interval: 50 },
      );
      await terminateOtherBackends(ctx.connectionId);
      await failed;

      const result = await withPoolClient(ctx.connectionId, (client) =>
        client.query<{ ok: number }>("SELECT 1 AS ok"),
      );
      expect(result.rows[0]?.ok).toBe(1);
      expect(uncaught).toEqual([]);
    });
  });

  describe.runIf(ctx.label === "postgres")("query timeout setting", () => {
    afterEach(async () => {
      await setQueryTimeout(DEFAULT_TIMEOUT);
    });

    it("stops a Query tab query that runs past the timeout", async () => {
      const { executeQuery } = await import("@/main/table-data-rows");
      await setQueryTimeout(1);

      await expect(
        executeQuery({
          connectionId: ctx.connectionId,
          queryId: "integration-timeout-query",
          sql: "SELECT pg_sleep(3)",
          page: 1,
          pageSize: 1,
        }),
      ).rejects.toThrow("Query exceeded the 1 s timeout set in Settings");
    });

    it("does not limit a query when the timeout is 0", async () => {
      const { executeQuery } = await import("@/main/table-data-rows");
      await setQueryTimeout(0);

      const result = await executeQuery({
        connectionId: ctx.connectionId,
        queryId: "integration-no-timeout-query",
        sql: "SELECT 1 AS done FROM pg_sleep(1.5)",
        page: 1,
        pageSize: 1,
      });
      expect(result.rows[0]).toMatchObject({ done: 1 });
    });

    it("stops a Data tab read that waits past the timeout", async () => {
      const { getRows } = await import("@/main/table-data-rows");
      const { withDedicatedClient } = await import("@/main/pg-utils");
      await setQueryTimeout(1);

      // A lock held elsewhere makes the read wait; lock waits count toward
      // statement_timeout.
      await withDedicatedClient(ctx.connectionId, async (locker) => {
        await locker.query("BEGIN");
        try {
          await locker.query("LOCK TABLE app.users IN ACCESS EXCLUSIVE MODE");
          await expect(
            getRows({
              connectionId: ctx.connectionId,
              schema: "app",
              table: "users",
              page: 1,
              pageSize: 5,
              query: NO_QUERY,
            }),
          ).rejects.toThrow("Query exceeded the 1 s timeout set in Settings");
        } finally {
          await locker.query("ROLLBACK");
        }
      });
    });

    describe("with a stricter database statement_timeout", () => {
      /**
       * Set the test database's default statement_timeout and drop the pool
       * so the next query opens a session that picks it up.
       */
      async function setDatabaseStatementTimeout(
        value: string | null,
      ): Promise<void> {
        const { withDedicatedClient, destroyPool } =
          await import("@/main/pg-utils");
        await withDedicatedClient(ctx.connectionId, (client) =>
          client.query(
            value === null
              ? `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I RESET statement_timeout', current_database()); END $$`
              : `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET statement_timeout = %L', current_database(), '${value}'); END $$`,
          ),
        );
        await destroyPool(ctx.connectionId);
      }

      afterEach(async () => {
        await setDatabaseStatementTimeout(null);
      });

      it("keeps the server's limit instead of loosening it to the app default", async () => {
        const { executeQuery, getRows } =
          await import("@/main/table-data-rows");
        const { withDedicatedClient } = await import("@/main/pg-utils");
        await setDatabaseStatementTimeout("1s");
        await setQueryTimeout(30);

        await expect(
          executeQuery({
            connectionId: ctx.connectionId,
            queryId: "integration-server-timeout-query",
            sql: "SELECT pg_sleep(3)",
            page: 1,
            pageSize: 1,
          }),
        ).rejects.toThrow(/server's statement_timeout/);

        await withDedicatedClient(ctx.connectionId, async (locker) => {
          await locker.query("BEGIN");
          try {
            await locker.query("LOCK TABLE app.users IN ACCESS EXCLUSIVE MODE");
            await expect(
              getRows({
                connectionId: ctx.connectionId,
                schema: "app",
                table: "users",
                page: 1,
                pageSize: 5,
                query: NO_QUERY,
              }),
            ).rejects.toThrow(/server's statement_timeout/);
          } finally {
            await locker.query("ROLLBACK");
          }
        });
      });

      it("still applies a stricter app timeout over a looser server limit", async () => {
        const { executeQuery } = await import("@/main/table-data-rows");
        await setDatabaseStatementTimeout("10s");
        await setQueryTimeout(1);

        await expect(
          executeQuery({
            connectionId: ctx.connectionId,
            queryId: "integration-app-over-server-timeout-query",
            sql: "SELECT pg_sleep(3)",
            page: 1,
            pageSize: 1,
          }),
        ).rejects.toThrow("Query exceeded the 1 s timeout set in Settings");
      });
    });

    it("keeps the timeout inside the Data tab's transaction", async () => {
      const { getRows } = await import("@/main/table-data-rows");
      const { withPoolClient } = await import("@/main/pg-utils");
      await setQueryTimeout(7);

      const rows = await getRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        page: 1,
        pageSize: 5,
        query: NO_QUERY,
      });
      expect(rows.rows).toHaveLength(5);

      // pg-pool reuses the most recently released client, so a leaked
      // session setting would show up here.
      const shown = await withPoolClient(ctx.connectionId, (client) =>
        client.query<{ statement_timeout: string }>("SHOW statement_timeout"),
      );
      expect(shown.rows[0]?.statement_timeout).not.toBe("7s");
    });
  });
}
