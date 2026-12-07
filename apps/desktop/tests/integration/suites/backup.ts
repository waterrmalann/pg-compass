import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Client } from "pg";
import { app, ipcMain } from "electron";
import { BackupChannels } from "@/shared/constants/ipc-channels";
import type { BackupInspection, BackupRunResult } from "@/shared/types/backup";
import { locatePgTool } from "@/main/shell-process";
import { createTempDir } from "../../support/store";
import { type IntegrationContext } from "./context";

const RENDERER_URL = "file:///app/index.html";

/** The app's own lookup, with no psql path configured. */
function hasPgTools(): boolean {
  const dump = locatePgTool("pg_dump", { configuredPath: "" });
  const restore = locatePgTool("pg_restore", { configuredPath: "" });
  return Boolean(dump && restore);
}

function skipReason(label: string): string | null {
  if (label !== "postgres") {
    return "PostgreSQL only: pg_dump cannot dump through the PGlite socket";
  }
  if (!process.env.PG_COMPASS_TEST_ADMIN_DATABASE_URL) {
    return "needs PG_COMPASS_TEST_ADMIN_DATABASE_URL to create the restore target";
  }
  if (!hasPgTools()) {
    return "pg_dump/pg_restore were not found on PATH or in the usual install folders";
  }
  return null;
}

function databaseUrl(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

async function countAppRows(url: string): Promise<Record<string, number>> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const tables = await client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'app' AND table_type = 'BASE TABLE'
       ORDER BY table_name`,
    );
    const counts: Record<string, number> = {};
    for (const { table_name: table } of tables.rows) {
      const quoted = `"app"."${table.replaceAll('"', '""')}"`;
      const result = await client.query<{ count: string }>(
        `SELECT count(*) AS count FROM ${quoted}`,
      );
      counts[table] = Number(result.rows[0]!.count);
    }
    return counts;
  } finally {
    await client.end();
  }
}

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

export function registerBackupTests(ctx: IntegrationContext) {
  const reason = skipReason(ctx.label);
  const title = reason
    ? `backup and restore round trip (skipped: ${reason})`
    : "backup and restore round trip";

  describe.skipIf(reason !== null)(title, () => {
    const adminUrl = process.env.PG_COMPASS_TEST_ADMIN_DATABASE_URL ?? "";
    const restoreDatabase = `pg_compass_restore_${randomUUID().replaceAll("-", "")}`;
    const handlers = new Map<string, Handler>();
    const mainFrame = { url: RENDERER_URL };
    const event = {
      senderFrame: mainFrame,
      sender: {
        id: 1,
        mainFrame,
        once: vi.fn(),
        send: vi.fn(),
        isDestroyed: () => false,
      },
    };
    let backupPath = "";
    let userDataDir = "";

    function handler(channel: string): Handler {
      const found = handlers.get(channel);
      if (!found) throw new Error(`No handler registered for ${channel}`);
      return found;
    }

    beforeAll(async () => {
      // Backups are written to `<userData>/backups`.
      userDataDir = createTempDir("pg-compass-backup-user-data-");
      vi.mocked(app.getPath).mockReturnValue(userDataDir);

      const { configureIpcSecurity } = await import("@/main/ipc-security");
      const { registerBackupHandlers } = await import("@/main/backup-ipc");
      const handle = vi.mocked(ipcMain.handle);
      const before = handle.mock.calls.length;
      configureIpcSecurity(RENDERER_URL);
      registerBackupHandlers();
      for (const [channel, fn] of handle.mock.calls.slice(before)) {
        handlers.set(channel, fn as Handler);
      }

      const admin = new Client({ connectionString: adminUrl });
      await admin.connect();
      try {
        await admin.query(`CREATE DATABASE ${restoreDatabase}`);
      } finally {
        await admin.end();
      }
    });

    afterAll(async () => {
      if (backupPath) {
        await handler(BackupChannels.DELETE_BACKUP)(event, {
          path: backupPath,
        }).catch(() => undefined);
      }
      fs.rmSync(userDataDir, { recursive: true, force: true });
      const admin = new Client({ connectionString: adminUrl });
      await admin.connect();
      try {
        await admin.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
           WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [restoreDatabase],
        );
        await admin.query(`DROP DATABASE IF EXISTS ${restoreDatabase}`);
      } finally {
        await admin.end();
      }
    });

    it("backs up the seeded database with pg_dump into the backups directory", async () => {
      const sourceDatabase = new URL(ctx.connectionUrl).pathname.slice(1);
      const response = (await handler(BackupChannels.BACKUP)(event, {
        runId: `backup-${randomUUID()}`,
        source: { connectionId: ctx.connectionId, database: sourceDatabase },
      })) as { success: boolean; data?: BackupRunResult; error?: string };

      expect(response.error).toBeUndefined();
      expect(response.data?.message).toBeUndefined();
      expect(response.data?.status).toBe("ok");
      backupPath = response.data!.backupPath!;
      expect(path.dirname(backupPath)).toBe(path.join(userDataDir, "backups"));
      expect(fs.statSync(backupPath).size).toBeGreaterThan(0);
      expect(fs.existsSync(`${backupPath}.json`)).toBe(true);

      const inspected = (await handler(BackupChannels.INSPECT_BACKUP)(event, {
        path: backupPath,
      })) as { success: boolean; data?: BackupInspection };
      expect(inspected.success).toBe(true);
      expect(inspected.data!.tables).toBeGreaterThanOrEqual(5);
      expect(inspected.data!.schemas).toBeGreaterThanOrEqual(1);
    }, 120_000);

    it("restores the backup into a fresh database with the same row counts", async () => {
      expect(backupPath).not.toBe("");
      const response = (await handler(BackupChannels.RESTORE)(event, {
        runId: `restore-${randomUUID()}`,
        target: { connectionId: ctx.connectionId, database: restoreDatabase },
        backupPath,
      })) as { success: boolean; data?: BackupRunResult; error?: string };

      expect(response.error).toBeUndefined();
      expect(response.data?.message).toBeUndefined();
      expect(response.data?.status).toBe("ok");

      const sourceCounts = await countAppRows(ctx.connectionUrl);
      const restoredCounts = await countAppRows(
        databaseUrl(adminUrl, restoreDatabase),
      );
      expect(Object.keys(sourceCounts)).toEqual(
        expect.arrayContaining(["users", "orders", "order_items", "notes"]),
      );
      expect(sourceCounts.users).toBeGreaterThan(0);
      expect(restoredCounts).toEqual(sourceCounts);
    }, 120_000);
  });
}
