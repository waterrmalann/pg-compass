import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dialog } from "electron";
import type { ConnectionConfig } from "@/shared/types/connection";
import { locatePgTool } from "@/main/shell-process";
import { buildConnectionFromUrl } from "../../support/postgres";
import {
  startTestSshServer,
  type TestSshServer,
} from "../../support/ssh-server";
import { createTempDir } from "../../support/store";
import { type IntegrationContext, NO_QUERY } from "./context";

/**
 * The same database, reached through an in-process SSH server: node-pg
 * (pooled, dedicated and per-database clients) and pg_dump must all go
 * through the tunnel.
 */
export function registerSshTunnelTests(ctx: IntegrationContext) {
  describe("SSH tunnel", () => {
    let sshServer: TestSshServer;
    let tunnelled: ConnectionConfig;
    let tunnelledUri: ConnectionConfig;
    const sshSettings = () => ({
      enabled: true,
      host: "127.0.0.1",
      port: sshServer.port,
      user: "deploy",
      authMethod: "password" as const,
      password: "tunnel-secret",
    });

    beforeAll(async () => {
      // PGlite serves one connection at a time; free it from the main pool.
      const { destroyPool } = await import("@/main/pg-utils");
      await destroyPool(ctx.connectionId);
      vi.mocked(dialog.showMessageBox).mockResolvedValue({
        response: 1,
        checkboxChecked: false,
      });
      sshServer = await startTestSshServer({
        username: "deploy",
        password: "tunnel-secret",
      });

      const direct = buildConnectionFromUrl(ctx.connectionUrl);
      const { createConnection } = await import("@/main/connection-store");
      tunnelled = createConnection({
        label: `${ctx.label} through SSH`,
        favourite: false,
        mode: "fields",
        fields: direct.fields,
        ssh: sshSettings(),
      });
      tunnelledUri = createConnection({
        label: `${ctx.label} URI through SSH`,
        favourite: false,
        mode: "uri",
        uri: ctx.connectionUrl,
        ssh: sshSettings(),
      });
    });

    afterAll(async () => {
      const { destroyPool } = await import("@/main/pg-utils");
      await destroyPool(tunnelled.id);
      await destroyPool(tunnelledUri.id);
      await sshServer.close();
    });

    /**
     * Opening a tunnel probes the database with a connection it closes at
     * once. On PGlite, wait for that close (and any earlier one) to land
     * before the pool connects, or the pool's connection is refused.
     */
    async function openTunnel(connection: ConnectionConfig): Promise<void> {
      const { ensureTunnel } = await import("@/main/ssh-tunnel");
      await ctx.waitForFreeConnection();
      await ensureTunnel(connection);
      await ctx.waitForFreeConnection();
    }

    it("runs pooled queries through the tunnel", async () => {
      const { withPoolClient } = await import("@/main/pg-utils");
      await openTunnel(tunnelled);

      const pooled = await withPoolClient(tunnelled.id, (client) =>
        client.query<{ db: string }>("SELECT current_database() AS db"),
      );

      expect(pooled.rows[0]!.db).toBe(tunnelled.fields!.database);
      // The opening probe, then the pooled connection.
      expect(sshServer.forwardCount()).toBeGreaterThanOrEqual(2);
      expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
    });

    // PGlite serves one connection at a time, and the pool holds it.
    it.runIf(ctx.label === "postgres")(
      "runs dedicated and per-database queries through the tunnel",
      async () => {
        const { withDedicatedClient, withDatabaseClient } =
          await import("@/main/pg-utils");
        const database = tunnelled.fields!.database;
        const forwardsBefore = sshServer.forwardCount();

        const dedicated = await withDedicatedClient(tunnelled.id, (client) =>
          client.query<{ one: number }>("SELECT 1 AS one"),
        );
        const perDatabase = await withDatabaseClient(
          tunnelled.id,
          database,
          (client) =>
            client.query<{ db: string }>("SELECT current_database() AS db"),
        );

        expect(dedicated.rows[0]!.one).toBe(1);
        expect(perDatabase.rows[0]!.db).toBe(database);
        expect(sshServer.forwardCount()).toBe(forwardsBefore + 2);
      },
    );

    it("reads table data through the tunnel", async () => {
      const { getRows } = await import("@/main/table-data-rows");
      const result = await getRows({
        connectionId: tunnelled.id,
        schema: "app",
        table: "users",
        page: 1,
        pageSize: 5,
        query: NO_QUERY,
      });
      expect(result.rows).toHaveLength(5);
    });

    it("runs queries for a URI connection through the tunnel", async () => {
      const { destroyPool, withPoolClient } = await import("@/main/pg-utils");
      // PGlite: release the single connection held by the fields pool.
      await destroyPool(tunnelled.id);
      const forwardsBefore = sshServer.forwardCount();
      await openTunnel(tunnelledUri);

      const result = await withPoolClient(tunnelledUri.id, (client) =>
        client.query<{ db: string }>("SELECT current_database() AS db"),
      );

      expect(result.rows[0]!.db).toBe(tunnelled.fields!.database);
      expect(sshServer.forwardCount()).toBeGreaterThan(forwardsBefore);
      await destroyPool(tunnelledUri.id);
    });

    const hasPgDump = Boolean(locatePgTool("pg_dump", { configuredPath: "" }));
    it.runIf(ctx.label === "postgres" && hasPgDump).each([
      ["fields", () => tunnelled],
      ["URI", () => tunnelledUri],
    ])(
      "dumps a %s connection through the tunnel with pg_dump",
      async (_mode, getConnection) => {
        const connection = getConnection();
        const { resolvePgToolTarget, buildPgDumpArgs, runPgTool } =
          await import("@/main/backup-process");
        const forwardsBefore = sshServer.forwardCount();
        const dumpPath = path.join(
          createTempDir("pg-compass-ssh-dump-"),
          "tunnelled.dump",
        );

        const target = await resolvePgToolTarget(
          connection,
          tunnelled.fields!.database,
        );
        try {
          const run = await runPgTool(
            "pg_dump",
            buildPgDumpArgs(target, dumpPath),
            target.env,
            () => undefined,
            { cancelled: false },
          );
          expect(run.error).toBeUndefined();
          expect(run.code, run.stderr).toBe(0);
        } finally {
          await target.cleanup();
        }

        expect(fs.statSync(dumpPath).size).toBeGreaterThan(0);
        expect(sshServer.forwardCount()).toBeGreaterThan(forwardsBefore);
      },
      30_000,
    );
  });
}
