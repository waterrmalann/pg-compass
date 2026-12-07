import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  statements: [] as string[],
  databasesReached: [] as string[],
}));

function fakeQuery(sql: string): { rows: unknown[] } {
  mocks.statements.push(sql);
  if (sql.includes("WHERE rolname = current_user")) {
    return {
      rows: [
        {
          rolname: "admin",
          rolsuper: true,
          rolcanlogin: true,
          rolcreaterole: true,
          rolcreatedb: true,
        },
      ],
    };
  }
  if (sql.includes("datistemplate")) {
    return {
      rows: [
        {
          datname: "app",
          datistemplate: false,
          datallowconn: true,
          owner: "admin",
          role_count: 2,
          can_connect: true,
          can_create: true,
          can_temp: true,
        },
        {
          datname: "locked",
          datistemplate: false,
          datallowconn: true,
          owner: "admin",
          role_count: 1,
          can_connect: false,
          can_create: false,
          can_temp: false,
        },
      ],
    };
  }
  if (sql.includes("relpages")) {
    return { rows: [{ size: "8192 kB" }] };
  }
  if (sql.includes("total_roles")) {
    return {
      rows: [
        { total_roles: 1, total_users: 1, superusers: 1, total_databases: 2 },
      ],
    };
  }
  if (sql.includes("pg_stat_activity")) {
    return { rows: [{ count: 1 }] };
  }
  return { rows: [] };
}

vi.mock("@/main/pg-utils", () => ({
  withPoolClient: vi.fn(
    async (_id: string, fn: (client: unknown) => Promise<unknown>) =>
      fn({ query: vi.fn(async (sql: string) => fakeQuery(sql)) }),
  ),
  withDatabaseClient: vi.fn(
    async (
      _id: string,
      database: string,
      fn: (client: unknown) => Promise<unknown>,
    ) => {
      mocks.databasesReached.push(database);
      return fn({ query: vi.fn(async (sql: string) => fakeQuery(sql)) });
    },
  ),
}));

import { buildSnapshot } from "@/main/roles-queries";

describe("buildSnapshot database sizes", () => {
  beforeEach(() => {
    mocks.statements = [];
    mocks.databasesReached = [];
  });

  it("never computes exact database sizes, which stat every file on disk", async () => {
    await buildSnapshot("conn-1");

    const exactSizeQueries = mocks.statements.filter((sql) =>
      sql.includes("pg_database_size"),
    );
    expect(exactSizeQueries).toEqual([]);
  });

  it("estimates the size of each reachable database from its own catalog", async () => {
    const snapshot = await buildSnapshot("conn-1");

    const app = snapshot.databases.find((db) => db.name === "app");
    const locked = snapshot.databases.find((db) => db.name === "locked");
    expect(app?.size).toBe("8192 kB");
    // Never connected to, so there is no catalog to estimate from.
    expect(mocks.databasesReached).toEqual(["app"]);
    expect(locked?.size).toBeNull();
  });
});
