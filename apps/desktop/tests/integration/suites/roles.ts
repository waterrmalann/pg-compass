import { afterAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { type IntegrationContext } from "./context";

export function registerRolesTests(ctx: IntegrationContext) {
  // -----------------------------------------------------------------------
  // Roles (pooled-connection mutations only: PGlite serves one socket)
  // -----------------------------------------------------------------------

  describe("roles management", () => {
    const roleSuffix = Date.now().toString(36);
    const loginRole = `pgc_login_${roleSuffix}`;
    const noPasswordRole = `pgc_nopass_${roleSuffix}`;
    const failedRole = `pgc failed "${roleSuffix}"`;
    const cloneRoleName = `pgc_clone_${roleSuffix}`;
    const parentRole = `pgc_parent_${roleSuffix}`;
    const accessRole = `pgc_access_${roleSuffix}`;

    async function queryRole<T>(
      sql: string,
      params: unknown[],
    ): Promise<T | undefined> {
      const { withPoolClient } = await import("@/main/pg-utils");
      return withPoolClient(ctx.connectionId, async (client) => {
        const result = await client.query(sql, params);
        return result.rows[0] as T | undefined;
      });
    }

    afterAll(async () => {
      const { withPoolClient, quoteIdent } = await import("@/main/pg-utils");
      await withPoolClient(ctx.connectionId, async (client) => {
        for (const role of [
          cloneRoleName,
          loginRole,
          noPasswordRole,
          failedRole,
          parentRole,
          accessRole,
        ]) {
          const exists = await client.query(
            "SELECT 1 FROM pg_roles WHERE rolname = $1",
            [role],
          );
          if (exists.rowCount === 0) continue;
          // Privileges granted in this database would block DROP ROLE.
          await client.query(`DROP OWNED BY ${quoteIdent(role)}`);
          await client.query(`DROP ROLE ${quoteIdent(role)}`);
        }
      });
    });

    it("creates a login role whose stored SCRAM verifier matches its password", async () => {
      const { createRole } = await import("@/main/roles-mutations");
      const { buildScramSha256Verifier } =
        await import("@/main/scram-verifier");
      await createRole({
        connectionId: ctx.connectionId,
        name: parentRole,
        login: false,
      });
      await createRole({
        connectionId: ctx.connectionId,
        name: loginRole,
        login: true,
        password: "pencil",
        membershipRoles: [parentRole],
      });

      const row = await queryRole<{ rolpassword: string }>(
        "SELECT rolpassword FROM pg_authid WHERE rolname = $1",
        [loginRole],
      );
      const stored = row?.rolpassword ?? "";
      expect(stored).toMatch(/^SCRAM-SHA-256\$4096:/);
      const saltBase64 = stored.split("$")[1]!.split(":")[1]!;
      expect(
        buildScramSha256Verifier("pencil", Buffer.from(saltBase64, "base64")),
      ).toBe(stored);
    });

    // PGlite does not authenticate, so only a real server proves the
    // verifier is one Postgres accepts.
    it.runIf(ctx.label === "postgres")(
      "lets the created login role sign in with its password",
      async () => {
        const url = new URL(ctx.connectionUrl);
        url.username = loginRole;
        url.password = "pencil";
        const roleSession = new Client({ connectionString: url.toString() });
        await roleSession.connect();
        try {
          const result = await roleSession.query<{ user: string }>(
            "SELECT current_user AS user",
          );
          expect(result.rows[0]!.user).toBe(loginRole);
        } finally {
          await roleSession.end();
        }
      },
    );

    it("reports hasPassword from pg_authid for superuser connections", async () => {
      const { createRole } = await import("@/main/roles-mutations");
      const { buildSidebarSummary } = await import("@/main/roles-queries");
      await createRole({
        connectionId: ctx.connectionId,
        name: noPasswordRole,
        login: true,
      });

      const summary = await buildSidebarSummary(ctx.connectionId);
      const byName = new Map(summary.roles.map((role) => [role.name, role]));
      expect(summary.currentUser.isSuperuser).toBe(true);
      expect(byName.get(loginRole)?.hasPassword).toBe(true);
      expect(byName.get(noPasswordRole)?.hasPassword).toBe(false);
    });

    it("rolls back CREATE ROLE when a membership grant fails", async () => {
      const { createRole } = await import("@/main/roles-mutations");
      await expect(
        createRole({
          connectionId: ctx.connectionId,
          name: failedRole,
          login: true,
          password: "secret",
          membershipRoles: [`pgc_missing_${roleSuffix}`],
        }),
      ).rejects.toThrow(/does not exist/);

      const row = await queryRole<{ count: number }>(
        "SELECT count(*)::int AS count FROM pg_roles WHERE rolname = $1",
        [failedRole],
      );
      expect(row?.count).toBe(0);
    });

    it("applies alterRole atomically", async () => {
      const { alterRole } = await import("@/main/roles-mutations");
      await expect(
        alterRole({
          connectionId: ctx.connectionId,
          name: loginRole,
          login: false,
          validUntil: "not a timestamp",
        }),
      ).rejects.toThrow();
      const unchanged = await queryRole<{ rolcanlogin: boolean }>(
        "SELECT rolcanlogin FROM pg_roles WHERE rolname = $1",
        [loginRole],
      );
      expect(unchanged?.rolcanlogin).toBe(true);

      await alterRole({
        connectionId: ctx.connectionId,
        name: loginRole,
        login: false,
        password: null,
      });
      const changed = await queryRole<{
        rolcanlogin: boolean;
        rolpassword: string | null;
      }>("SELECT rolcanlogin, rolpassword FROM pg_authid WHERE rolname = $1", [
        loginRole,
      ]);
      expect(changed).toEqual({ rolcanlogin: false, rolpassword: null });
    });

    it("clones a role together with its memberships", async () => {
      const { cloneRole } = await import("@/main/roles-mutations");
      const { fetchMemberships } = await import("@/main/roles-queries");
      const { withPoolClient } = await import("@/main/pg-utils");
      await cloneRole({
        connectionId: ctx.connectionId,
        sourceName: loginRole,
        newName: cloneRoleName,
      });

      const memberships = await withPoolClient(ctx.connectionId, (client) =>
        fetchMemberships(client, cloneRoleName),
      );
      expect(memberships.map((m) => m.parentName)).toEqual([parentRole]);
    });

    async function accessOf(table: string) {
      const row = await queryRole<{
        usage: boolean;
        select: boolean;
        insert: boolean;
      }>(
        `SELECT has_schema_privilege($1, 'app', 'USAGE') AS usage,
                has_table_privilege($1, $2, 'SELECT') AS select,
                has_table_privilege($1, $2, 'INSERT') AS insert`,
        [accessRole, table],
      );
      return row!;
    }

    async function currentDatabase(): Promise<string> {
      const row = await queryRole<{ name: string }>(
        "SELECT current_database() AS name",
        [],
      );
      return row!.name;
    }

    // Both open a second connection to the database, which PGlite's single
    // socket cannot serve.
    it.runIf(ctx.label === "postgres")(
      "replaces a role's database access level, including future tables",
      async () => {
        const { createRole, setDbAccessLevel } =
          await import("@/main/roles-mutations");
        const { withPoolClient } = await import("@/main/pg-utils");
        await createRole({
          connectionId: ctx.connectionId,
          name: accessRole,
          login: false,
        });
        const access = {
          connectionId: ctx.connectionId,
          userName: accessRole,
          databaseName: await currentDatabase(),
        };

        await setDbAccessLevel({
          ...access,
          level: "readwrite",
          applyToFutureTables: false,
        });
        expect(await accessOf("app.orders")).toEqual({
          usage: true,
          select: true,
          insert: true,
        });

        await setDbAccessLevel({
          ...access,
          level: "readonly",
          applyToFutureTables: true,
        });
        expect(await accessOf("app.orders")).toEqual({
          usage: true,
          select: true,
          insert: false,
        });
        await withPoolClient(ctx.connectionId, (client) =>
          client.query("CREATE TABLE app.created_later (id INT)"),
        );
        expect(await accessOf("app.created_later")).toEqual({
          usage: true,
          select: true,
          insert: false,
        });

        await setDbAccessLevel({
          ...access,
          level: "none",
          applyToFutureTables: false,
        });
        expect(await accessOf("app.orders")).toEqual({
          usage: false,
          select: false,
          insert: false,
        });
      },
    );

    it.runIf(ctx.label === "postgres")(
      "restricts a role to the listed tables of a schema",
      async () => {
        const { setDbAccessLevel, setTableRestrictions } =
          await import("@/main/roles-mutations");
        const access = {
          connectionId: ctx.connectionId,
          userName: accessRole,
          databaseName: await currentDatabase(),
        };
        // Start from read access to every table, which the restriction
        // must take away from the unlisted ones.
        await setDbAccessLevel({
          ...access,
          level: "readonly",
          applyToFutureTables: false,
        });

        await setTableRestrictions({
          ...access,
          tables: [
            { schema: "app", name: "orders", level: "readonly" },
            { schema: "app", name: "notes", level: "readwrite" },
          ],
        });

        expect(await accessOf("app.orders")).toEqual({
          usage: true,
          select: true,
          insert: false,
        });
        expect(await accessOf("app.notes")).toEqual({
          usage: true,
          select: true,
          insert: true,
        });
        expect(await accessOf("app.users")).toEqual({
          usage: true,
          select: false,
          insert: false,
        });
      },
    );

    // Per-database reads open a second connection, which PGlite cannot serve.
    it.runIf(ctx.label === "postgres")(
      "estimates database sizes from the catalog in the roles snapshot",
      async () => {
        const { buildSnapshot } = await import("@/main/roles-queries");
        const current = await queryRole<{ name: string }>(
          "SELECT current_database() AS name",
          [],
        );
        await queryRole("ANALYZE app.users", []);

        const snapshot = await buildSnapshot(ctx.connectionId);

        const database = snapshot.databases.find(
          (db) => db.name === current?.name,
        );
        expect(database?.size).toMatch(/^\d+ (bytes|kB|MB|GB|TB)$/);
      },
      // The snapshot opens one short connection per reachable database.
      30_000,
    );
  });
}
