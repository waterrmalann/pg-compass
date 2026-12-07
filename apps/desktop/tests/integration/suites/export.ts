import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import type { WebContents } from "electron";
import { createTempDir } from "../../support/store";
import { type IntegrationContext } from "./context";

export function registerExportTests(ctx: IntegrationContext) {
  // -----------------------------------------------------------------------
  // sqlDump (COPY TO STDOUT)
  // -----------------------------------------------------------------------

  it("dumps every row once and counts rows that span stream chunks", async () => {
    const { withPoolClient } = await import("@/main/pg-utils");
    const { sqlDump } = await import("@/main/table-data-export");
    // ~400 KB of COPY output, far more than one 64 KB socket read.
    await withPoolClient(ctx.connectionId, async (client) => {
      await client.query("DROP TABLE IF EXISTS app.dump_target");
      await client.query(
        "CREATE TABLE app.dump_target AS SELECT g AS id, repeat('x', 200) AS padding FROM generate_series(1, 2000) AS g",
      );
    });
    const filePath = path.join(
      createTempDir("pg-compass-sql-dump-"),
      "dump.txt",
    );

    const result = await sqlDump(
      {
        connectionId: ctx.connectionId,
        schema: "app",
        table: "dump_target",
        filePath,
      },
      { send: () => undefined } as unknown as WebContents,
    );

    const lines = fs.readFileSync(filePath, "utf8").trimEnd().split("\n");
    expect(lines).toHaveLength(2000);
    expect(lines[0]).toBe(`1\t${"x".repeat(200)}`);
    expect(result.rowCount).toBe(2000);
  });
}
