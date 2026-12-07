import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { WebContents } from "electron";
import { createTempDir } from "../../support/store";
import {
  type IntegrationContext,
  resetDeleteTarget,
  countDeleteTarget,
} from "./context";

export function registerRawSqlTests(ctx: IntegrationContext) {
  // -----------------------------------------------------------------------
  // Raw SQL (Query tab, export) cannot write
  // -----------------------------------------------------------------------

  describe("raw SQL write protection", () => {
    const noopSender = { send: () => undefined } as unknown as WebContents;
    // A SELECT that writes: only the read-only transaction can stop it.
    const WRITING_SELECT = "SELECT app.purge_delete_target() AS purged";

    beforeAll(async () => {
      await resetDeleteTarget(ctx.connectionId);
      const { withPoolClient } = await import("@/main/pg-utils");
      await withPoolClient(ctx.connectionId, (client) =>
        client.query(
          `CREATE OR REPLACE FUNCTION app.purge_delete_target() RETURNS integer
           LANGUAGE sql AS $$ DELETE FROM app.delete_target RETURNING 1 $$`,
        ),
      );
    });

    it("runs ad-hoc queries in a read-only transaction", async () => {
      await resetDeleteTarget(ctx.connectionId);
      const { executeQuery } = await import("@/main/table-data-rows");
      await expect(
        executeQuery({
          connectionId: ctx.connectionId,
          queryId: "integration-writing-select",
          sql: WRITING_SELECT,
          page: 1,
          pageSize: 25,
        }),
      ).rejects.toThrow(/read-only transaction/i);
      expect(await countDeleteTarget(ctx.connectionId)).toBe(5);
    });

    it("rejects statements stacked into an ad-hoc query", async () => {
      await resetDeleteTarget(ctx.connectionId);
      const { executeQuery } = await import("@/main/table-data-rows");
      // Closes the count wrapper's subquery, ends the read-only transaction
      // and deletes, if it ever ran as a simple-protocol multi-statement.
      await expect(
        executeQuery({
          connectionId: ctx.connectionId,
          queryId: "integration-stacked",
          sql: "SELECT 1) s; COMMIT; DELETE FROM app.delete_target; SELECT (1",
          page: 1,
          pageSize: 25,
        }),
      ).rejects.toThrow(/multiple commands/i);
      expect(await countDeleteTarget(ctx.connectionId)).toBe(5);
    });

    it("exports raw SQL in a read-only transaction", async () => {
      await resetDeleteTarget(ctx.connectionId);
      const { exportData } = await import("@/main/table-data-export");
      const directory = createTempDir("pg-compass-sql-export-");
      await expect(
        exportData(
          {
            connectionId: ctx.connectionId,
            format: "csv",
            filePath: path.join(directory, "gone.csv"),
            sql: WRITING_SELECT,
          },
          noopSender,
        ),
      ).rejects.toThrow(/read-only transaction/i);
      expect(await countDeleteTarget(ctx.connectionId)).toBe(5);
    });

    // set_config(..., false) is session-scoped once its transaction commits,
    // so a committed read-only transaction would leak it to whichever later
    // operation reuses the pooled client.
    const LEAKING_SELECT =
      "SELECT set_config('DateStyle', 'SQL, DMY', false) AS style";

    async function readPooledDateStyle(): Promise<string | undefined> {
      const { withPoolClient } = await import("@/main/pg-utils");
      // pg-pool hands out the most recently released client first.
      const shown = await withPoolClient(ctx.connectionId, (client) =>
        client.query<{ style: string }>(
          "SELECT current_setting('DateStyle') AS style",
        ),
      );
      return shown.rows[0]?.style;
    }

    it("does not keep session settings changed by an ad-hoc query", async () => {
      const { executeQuery } = await import("@/main/table-data-rows");
      const result = await executeQuery({
        connectionId: ctx.connectionId,
        queryId: "integration-session-setting",
        sql: LEAKING_SELECT,
        page: 1,
        pageSize: 25,
      });
      expect(result.rows[0]).toMatchObject({ style: "SQL, DMY" });
      expect(await readPooledDateStyle()).not.toBe("SQL, DMY");
    });

    it("does not keep session settings changed by an exported query", async () => {
      const { exportData } = await import("@/main/table-data-export");
      const directory = createTempDir("pg-compass-sql-export-");
      const result = await exportData(
        {
          connectionId: ctx.connectionId,
          format: "csv",
          filePath: path.join(directory, "style.csv"),
          sql: LEAKING_SELECT,
        },
        noopSender,
      );
      expect(result.rowCount).toBe(1);
      expect(await readPooledDateStyle()).not.toBe("SQL, DMY");
    });

    it("removes the partial file when an export fails mid-stream", async () => {
      const { exportData } = await import("@/main/table-data-export");
      const directory = createTempDir("pg-compass-sql-export-");
      // The first 1,000-row batch is written before row 1,500 divides by zero.
      await expect(
        exportData(
          {
            connectionId: ctx.connectionId,
            format: "csv",
            filePath: path.join(directory, "partial.csv"),
            sql: "SELECT g, 1 / (g - 1500) AS ratio FROM generate_series(1, 2000) AS g",
          },
          noopSender,
        ),
      ).rejects.toThrow(/division by zero/i);
      expect(fs.readdirSync(directory)).toEqual([]);
    });
  });
}
