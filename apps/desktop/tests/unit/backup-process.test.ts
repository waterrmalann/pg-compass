import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { ConnectionConfig } from "@/shared/types/connection";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, default: { ...actual, spawn }, spawn };
});

vi.mock("@/main/connection-store", () => ({
  getConnectionById: vi.fn(),
}));

vi.mock("@/main/ssh-tunnel", () => ({
  ensureTunnel: vi.fn(async (connection: ConnectionConfig) =>
    connection.ssh?.enabled ? 6543 : undefined,
  ),
}));

const settings = vi.hoisted(() => ({ general: { psqlPath: "" } }));
vi.mock("@/main/settings-store", () => ({ getSettings: () => settings }));

import {
  buildPgDumpArgs,
  buildPgRestoreArgs,
  buildPgRestoreListArgs,
  quoteConninfoValue,
  resolvePgToolTarget,
  runPgTool,
} from "@/main/backup-process";

const HOSTILE_DATABASE = "host=evil dbname=x";
const INLINE_CA = "-----BEGIN CERTIFICATE-----\nCA\n-----END CERTIFICATE-----";

const fieldsConnection: ConnectionConfig = {
  id: "conn-1",
  label: "Local",
  favourite: false,
  mode: "fields",
  fields: {
    host: "localhost",
    port: 5432,
    database: "postgres",
    user: "o'brien",
    password: "field-secret",
  },
};

function writeTempFile(name: string, contents: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pg-compass-test-"));
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, contents, "utf8");
  return filePath;
}

describe("conninfo and database name handling", () => {
  it("backslash-escapes quotes and backslashes in conninfo values", () => {
    expect(quoteConninfoValue(String.raw`it's a\b`)).toBe(
      String.raw`'it\'s a\\b'`,
    );
  });

  it("passes a hostile database name as a quoted dbname value (fields)", async () => {
    const target = await resolvePgToolTarget(
      fieldsConnection,
      HOSTILE_DATABASE,
    );

    expect(target.dbname).toBe(
      String.raw`host='localhost' port='5432' user='o\'brien' dbname='host=evil dbname=x'`,
    );
    expect(target.env).toEqual({ PGPASSWORD: "field-secret" });
    await target.cleanup();
  });

  it("percent-encodes the database into URI paths and keeps the password off argv", async () => {
    const target = await resolvePgToolTarget(
      {
        ...fieldsConnection,
        mode: "uri",
        fields: undefined,
        uri: "postgresql://app:p%40ss@db.example.com:5433/orig?dbname=other&application_name=x",
      },
      HOSTILE_DATABASE,
    );

    const url = new URL(target.dbname);
    expect(url.hostname).toBe("db.example.com");
    expect(url.password).toBe("");
    expect(url.searchParams.has("dbname")).toBe(false);
    expect(decodeURIComponent(url.pathname.slice(1))).toBe(HOSTILE_DATABASE);
    expect(target.dbname).not.toContain("=evil");
    expect(target.env).toEqual({ PGPASSWORD: "p@ss" });
  });

  it("moves a password query parameter off argv", async () => {
    const target = await resolvePgToolTarget(
      {
        ...fieldsConnection,
        mode: "uri",
        fields: undefined,
        uri: "postgresql://app:userinfo@db.example.com/orig?password=q%26secret&sslmode=require",
      },
      "shop",
    );

    expect(target.dbname).not.toContain("secret");
    expect(target.dbname).not.toContain("userinfo");
    expect(new URL(target.dbname).searchParams.get("sslmode")).toBe("require");
    expect(target.env).toEqual({ PGPASSWORD: "q&secret" });
  });

  const sshConfig = {
    enabled: true,
    host: "bastion",
    port: 22,
    user: "deploy",
    authMethod: "password" as const,
  };

  it("connects through the SSH tunnel but keeps the host name for TLS", async () => {
    const target = await resolvePgToolTarget(
      { ...fieldsConnection, ssh: sshConfig },
      "app",
    );

    expect(target.dbname).toContain(
      `host=${quoteConninfoValue(fieldsConnection.fields!.host)}`,
    );
    expect(target.dbname).toContain("port='6543'");
    expect(target.dbname).toContain("hostaddr='127.0.0.1'");
  });

  it("points a tunnelled URI at the tunnel with hostaddr", async () => {
    const target = await resolvePgToolTarget(
      {
        id: "c",
        label: "Tunnelled URI",
        favourite: false,
        mode: "uri",
        uri: "postgresql://app:secret@db.internal:5432/postgres?sslmode=verify-full",
        ssh: sshConfig,
      },
      "app",
    );

    const url = new URL(target.dbname);
    expect(url.hostname).toBe("db.internal");
    expect(url.port).toBe("6543");
    expect(url.searchParams.get("hostaddr")).toBe("127.0.0.1");
    expect(url.searchParams.get("sslmode")).toBe("verify-full");
    expect(target.env.PGPASSWORD).toBe("secret");
  });

  it("attaches option values and ends options before positional paths", () => {
    const target = { dbname: "-x", env: {}, cleanup: async () => undefined };
    expect(buildPgDumpArgs(target, "/tmp/-a.dump")).toEqual([
      "--no-owner",
      "--no-acl",
      "--format=custom",
      "--file=/tmp/-a.dump",
      "--dbname=-x",
    ]);
    const restoreArgs = buildPgRestoreArgs(target, "-a.dump");
    expect(restoreArgs.slice(-2)).toEqual(["--", "-a.dump"]);
    expect(restoreArgs).toContain("--dbname=-x");
    expect(buildPgRestoreListArgs("-a.dump")).toEqual([
      "--list",
      "--",
      "-a.dump",
    ]);
  });
});

describe("SSL environment mapping", () => {
  it("maps verified SSL to verify-full and writes PEMs to a private directory", async () => {
    const certPath = writeTempFile("client.crt", "CERT");
    const keyPath = writeTempFile("client.key", "KEY");
    const target = await resolvePgToolTarget(
      {
        ...fieldsConnection,
        ssl: {
          enabled: true,
          rejectUnauthorized: true,
          caSource: "inline",
          ca: INLINE_CA,
          cert: certPath,
          key: keyPath,
        },
      },
      "app",
    );

    expect(target.env.PGSSLMODE).toBe("verify-full");
    const pemDir = path.dirname(target.env.PGSSLROOTCERT!);
    expect(path.dirname(target.env.PGSSLCERT!)).toBe(pemDir);
    expect(path.dirname(target.env.PGSSLKEY!)).toBe(pemDir);
    expect(fs.readFileSync(target.env.PGSSLROOTCERT!, "utf8")).toBe(INLINE_CA);
    expect(fs.readFileSync(target.env.PGSSLKEY!, "utf8")).toBe("KEY");

    await target.cleanup();
    expect(fs.existsSync(pemDir)).toBe(false);
  });

  // Windows has no POSIX file modes; there the directory ACL protects it.
  it.skipIf(process.platform === "win32")(
    "writes the client key readable by the owner only",
    async () => {
      const keyPath = writeTempFile("client.key", "KEY");
      const target = await resolvePgToolTarget(
        {
          ...fieldsConnection,
          ssl: { enabled: true, rejectUnauthorized: true, key: keyPath },
        },
        "app",
      );

      const keyMode = fs.statSync(target.env.PGSSLKEY!).mode & 0o777;
      expect(keyMode).toBe(0o600);
      await target.cleanup();
    },
  );

  it("maps unverified SSL to require without trusting a CA file", async () => {
    const target = await resolvePgToolTarget(
      {
        ...fieldsConnection,
        ssl: {
          enabled: true,
          rejectUnauthorized: false,
          caSource: "inline",
          ca: INLINE_CA,
        },
      },
      "app",
    );
    expect(target.env).toEqual({
      PGPASSWORD: "field-secret",
      PGSSLMODE: "require",
    });
  });

  it("applies SSL to URI connections and uses the system trust store without a CA", async () => {
    const target = await resolvePgToolTarget(
      {
        ...fieldsConnection,
        mode: "uri",
        fields: undefined,
        uri: "postgresql://app@db.example.com/orig",
        ssl: { enabled: true },
      },
      "app",
    );
    expect(target.env).toEqual({
      PGSSLMODE: "verify-full",
      PGSSLROOTCERT: "system",
    });
  });

  it("ignores saved SSL settings while SSL is disabled", async () => {
    const target = await resolvePgToolTarget(
      {
        ...fieldsConnection,
        ssl: {
          enabled: false,
          rejectUnauthorized: true,
          caSource: "inline",
          ca: INLINE_CA,
        },
      },
      "app",
    );
    expect(target.env).toEqual({ PGPASSWORD: "field-secret" });
  });
});

describe("runPgTool", () => {
  it("never starts the tool when the run was cancelled during preparation", async () => {
    spawn.mockClear();
    const result = await runPgTool("pg_restore", [], {}, vi.fn(), {
      cancelled: true,
    });
    expect(result).toEqual({ code: -1, stdout: "", stderr: "" });
    expect(spawn).not.toHaveBeenCalled();
  });

  // The Windows installer never adds its bin folder to PATH, so the tools
  // must be found like psql: beside a configured psql first.
  it("spawns the tool found beside the configured psql", async () => {
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "pg-compass-bin-"));
    const toolName = process.platform === "win32" ? "pg_dump.EXE" : "pg_dump";
    const pgDump = path.join(binDir, toolName);
    fs.writeFileSync(pgDump, "#!/bin/sh\n", { mode: 0o755 });
    settings.general.psqlPath = path.join(binDir, "psql");
    const child = new EventEmitter();
    spawn.mockClear();
    spawn.mockReturnValue(child);

    try {
      const running = runPgTool("pg_dump", ["--version"], {}, vi.fn(), {
        cancelled: false,
      });
      child.emit("close", 0);
      await expect(running).resolves.toMatchObject({ code: 0 });
      expect(spawn).toHaveBeenCalledWith(
        pgDump,
        ["--version"],
        expect.objectContaining({ shell: false }),
      );
    } finally {
      settings.general.psqlPath = "";
      fs.rmSync(binDir, { recursive: true, force: true });
    }
  });

  it("explains how to make a missing client tool findable", async () => {
    const child = new EventEmitter();
    spawn.mockReturnValue(child);
    // Either the lookup finds nothing, or the tool is gone by spawn time.
    const running = runPgTool("pg_dump", [], {}, vi.fn(), { cancelled: false });

    child.emit(
      "error",
      Object.assign(new Error("spawn pg_dump ENOENT"), { code: "ENOENT" }),
    );
    const result = await running;
    expect(result.code).toBe(-1);
    expect(result.error).toMatch(/^pg_dump was not found/);
    expect(result.error).toMatch(/Settings → General/);
  });
});
