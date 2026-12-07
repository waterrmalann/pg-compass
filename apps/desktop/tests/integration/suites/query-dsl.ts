import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { WebContents } from "electron";
import { createTempDir } from "../../support/store";
import { tracksTableLocks } from "../../support/capabilities";
import {
  type IntegrationContext,
  NO_QUERY,
  resetDeleteTarget,
  countDeleteTarget,
} from "./context";

export function registerQueryDslTests(ctx: IntegrationContext) {
  // -----------------------------------------------------------------------
  // Data-tab query DSL
  // -----------------------------------------------------------------------

  describe("query DSL", () => {
    async function usersQuery(
      query: Partial<typeof NO_QUERY>,
      page = 1,
      pageSize = 25,
    ) {
      const { getRows } = await import("@/main/table-data-rows");
      return getRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        page,
        pageSize,
        query: { ...NO_QUERY, ...query },
      });
    }

    async function expectDslFailure(
      promise: Promise<unknown>,
      expected: { field: string; code?: string },
    ) {
      const { QueryDslFailure } = await import("@/main/query-dsl/prepare");
      const error = await promise.then(
        () => null,
        (err: unknown) => err,
      );
      expect(error).toBeInstanceOf(QueryDslFailure);
      expect(
        (error as InstanceType<typeof QueryDslFailure>).errors[0],
      ).toMatchObject(expected);
    }

    it("combines filter, projection and sort with aliases, count and pages", async () => {
      const query = {
        filter: "status = 'active' AND id >= 60",
        projection: "id, display_name AS name",
        sort: "login_count DESC",
      };
      const first = await usersQuery(query, 1, 5);
      const second = await usersQuery(query, 2, 5);

      // 60..120 minus the 9 multiples of 7 marked inactive.
      expect(first.totalCount).toBe(52);
      expect(first.columns.map((column) => column.name)).toEqual([
        "id",
        "name",
      ]);
      expect(first.rows[0]).toEqual({ id: 120, name: "User 120" });
      expect(first.rows.map((row) => row.id)).toEqual([
        120, 118, 117, 116, 115,
      ]);
      expect(second.rows.map((row) => row.id)).toEqual([
        114, 113, 111, 110, 109,
      ]);
      expect(first.primaryKey).toBeNull();
      expect(first.columns[1]).not.toHaveProperty("isNullable");
    });

    it("keeps edit identity and metadata for filter- and sort-only results", async () => {
      const result = await usersQuery({
        filter: "role = 'admin'",
        sort: "id -1",
      });

      expect(result.primaryKey).toEqual(["id"]);
      expect(result.totalCount).toBe(40);
      expect(result.rows[0]?.id).toBe(120);
      const role = result.columns.find((column) => column.name === "role");
      expect(role?.enumLabels).toEqual(["admin", "editor", "viewer"]);
      expect(
        result.columns.find((column) => column.name === "email")?.isNullable,
      ).toBe(false);
    });

    it("matches the unfiltered default when every field is empty", async () => {
      const result = await usersQuery({}, 1, 3);
      expect(result.totalCount).toBe(120);
      expect(result.rows.map((row) => row.id)).toEqual([1, 2, 3]);
      expect(result.primaryKey).toEqual(["id"]);
    });

    // Rows 61..120 are never modified by earlier write tests.
    it.each([
      ["is_verified = TRUE", 20],
      ["is_verified IN (true, false)", 60],
      ["score > 11.5", 5],
      ["score >= 1.15e1", 6],
      ["balance_cents = 120000", 1],
      ["balance_cents >= -1", 60],
      ["login_count NOT IN (61, 62, 63)", 57],
      ["created_at >= '2000-01-01'", 60],
      ["external_id = '00000000-0000-0000-0000-000000000077'", 1],
      ["role IN ('admin')", 20],
      ["role > 'editor'", 20],
      [`profile = '{"rank": 61, "tags": ["seed", "user"]}'`, 1],
      ["contact_email LIKE '%@%'", 0],
      ["tags IS NOT NULL", 60],
      ["profile_note IS NULL", 12],
      ["display_name ILIKE 'user 1%'", 21],
    ])("filters %s", async (filter, expectedCount) => {
      const result = await usersQuery({ filter: `id > 60 AND (${filter})` });
      expect(result.totalCount).toBe(expectedCount);
    });

    it("applies AND before OR, and parentheses override it", async () => {
      const withoutParens = await usersQuery({
        filter: "id = 1 OR id = 2 AND status = 'inactive'",
      });
      const withParens = await usersQuery({
        filter: "(id = 1 OR id = 2) AND status = 'inactive'",
      });
      expect(withoutParens.totalCount).toBe(1);
      expect(withParens.totalCount).toBe(0);
    });

    it("rejects operators a type family does not support before querying", async () => {
      await expectDslFailure(usersQuery({ filter: "tags = 'seed'" }), {
        field: "filter",
        code: "operator-not-supported",
      });
      await expectDslFailure(usersQuery({ filter: "login_count LIKE '1%'" }), {
        field: "filter",
        code: "operator-not-supported",
      });
      await expectDslFailure(usersQuery({ filter: "login_count = '1'" }), {
        field: "filter",
        code: "literal-type-mismatch",
      });
    });

    it("reports unknown columns in projection and sort with suggestions", async () => {
      const { QueryDslFailure } = await import("@/main/query-dsl/prepare");
      const error = await usersQuery({
        projection: "id, display_nam",
        sort: "created DESC",
      }).catch((err: unknown) => err);
      expect(error).toBeInstanceOf(QueryDslFailure);
      const errors = (error as InstanceType<typeof QueryDslFailure>).errors;
      expect(errors).toEqual([
        expect.objectContaining({
          field: "projection",
          code: "unknown-column",
          from: 4,
          to: 15,
          message: expect.stringContaining("display_name"),
        }),
        expect.objectContaining({ field: "sort", code: "unknown-column" }),
      ]);
    });

    it("rolls back and stays usable after a database conversion error", async () => {
      await expect(
        usersQuery({ filter: "external_id = 'not-a-uuid'" }),
      ).rejects.toThrow(/uuid/i);
      const result = await usersQuery({ filter: "id = 1" });
      expect(result.totalCount).toBe(1);
    });

    it("applies Skip and Limit to the count and the pages", async () => {
      const query = {
        filter: "id > 60",
        sort: "id",
        skip: "5",
        limit: "12",
      };
      const first = await usersQuery(query, 1, 5);
      const third = await usersQuery(query, 3, 5);
      const past = await usersQuery(query, 4, 5);

      expect(first.totalCount).toBe(12);
      expect(first.rows.map((row) => row.id)).toEqual([66, 67, 68, 69, 70]);
      expect(third.rows.map((row) => row.id)).toEqual([76, 77]);
      expect(past.rows).toEqual([]);
      expect(past.columns.length).toBeGreaterThan(0);

      const beyond = await usersQuery({ filter: "id > 60", skip: "500" });
      expect(beyond.totalCount).toBe(0);
      expect(beyond.rows).toEqual([]);
    });

    it("returns every column except the excluded ones", async () => {
      const result = await usersQuery({
        filter: "id = 61",
        projection: "-profile, -tags, -role_history",
      });
      const names = result.columns.map((column) => column.name);
      expect(names).not.toContain("profile");
      expect(names).not.toContain("tags");
      expect(names).toContain("display_name");
      expect(names[0]).toBe("id");
      expect(result.rows[0]).not.toHaveProperty("profile");
      expect(result.primaryKey).toBeNull();
    });

    it("previews the export SQL with Skip/Limit parameters and no execution", async () => {
      const { previewQuerySql } = await import("@/main/table-data-export");
      const preview = await previewQuerySql({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
        query: {
          ...NO_QUERY,
          filter: "role = 'admin'",
          projection: "id, display_name AS name",
          sort: "id DESC",
          skip: "2",
          limit: "3",
        },
      });
      expect(preview).toEqual({
        sql: [
          'SELECT "id", "display_name" AS "name"',
          'FROM "app"."users"',
          'WHERE "role" = $1',
          'ORDER BY "app"."users"."id" DESC',
          "OFFSET $2",
          "LIMIT $3",
        ].join("\n"),
        values: ["admin", 2, 3],
      });
    });

    it("holds the requested lock on the relation after binding", async (context) => {
      if (!(await tracksTableLocks(ctx.connectionId))) context.skip();
      const { withPoolClient } = await import("@/main/pg-utils");
      const { bindAndCompile, parseDataQueryOrThrow } =
        await import("@/main/query-dsl/prepare");
      const ast = parseDataQueryOrThrow({ ...NO_QUERY, filter: "id = 1" });
      const modes = await withPoolClient(ctx.connectionId, async (client) => {
        await client.query("BEGIN");
        try {
          await bindAndCompile(client, "app", "users", ast, "ROW EXCLUSIVE");
          const locks = await client.query<{ mode: string }>(
            `SELECT mode FROM pg_locks
             WHERE relation = 'app.users'::regclass
               AND pid = pg_backend_pid()`,
          );
          return locks.rows.map((row) => row.mode);
        } finally {
          await client.query("ROLLBACK");
        }
      });
      expect(modes).toContain("RowExclusiveLock");
    });

    it("queries materialized views, which LOCK TABLE refuses", async () => {
      const { withPoolClient } = await import("@/main/pg-utils");
      const { getRows } = await import("@/main/table-data-rows");
      const { previewQuerySql } = await import("@/main/table-data-export");
      await withPoolClient(ctx.connectionId, async (client) => {
        await client.query("DROP MATERIALIZED VIEW IF EXISTS app.user_mv");
        await client.query(
          "CREATE MATERIALIZED VIEW app.user_mv AS SELECT id, display_name FROM app.users WHERE id <= 10",
        );
      });
      const query = { ...NO_QUERY, filter: "id > 5", sort: "id DESC" };

      const result = await getRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "user_mv",
        page: 1,
        pageSize: 25,
        query,
      });
      expect(result.rows.map((row) => row.id)).toEqual([10, 9, 8, 7, 6]);
      expect(result.primaryKey).toBeNull();
      await expect(
        previewQuerySql({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "user_mv",
          query,
        }),
      ).resolves.toMatchObject({ values: ["5"] });
    });

    it("serves roles that only hold column-level SELECT", async (context) => {
      if (!(await tracksTableLocks(ctx.connectionId))) context.skip();
      const { withPoolClient } = await import("@/main/pg-utils");
      const { bindAndCompile, parseDataQueryOrThrow } =
        await import("@/main/query-dsl/prepare");
      const ast = parseDataQueryOrThrow({
        ...NO_QUERY,
        filter: "id = 1",
        projection: "id",
      });
      const rows = await withPoolClient(ctx.connectionId, async (client) => {
        await client.query("BEGIN");
        try {
          await client.query("CREATE ROLE pgc_column_reader NOLOGIN");
          await client.query("GRANT USAGE ON SCHEMA app TO pgc_column_reader");
          await client.query(
            "GRANT SELECT (id) ON app.users TO pgc_column_reader",
          );
          await client.query("SET LOCAL ROLE pgc_column_reader");
          const { compiled } = await bindAndCompile(
            client,
            "app",
            "users",
            ast,
            "ACCESS SHARE",
          );
          const result = await client.query(
            `SELECT ${compiled.selectListSql} FROM app.users WHERE ${compiled.whereSql}`,
            compiled.values,
          );
          return result.rows;
        } finally {
          await client.query("ROLLBACK");
        }
      });
      expect(rows).toEqual([{ id: 1 }]);
    });

    it("sorts by source columns even when an alias shares their name", async () => {
      const { withPoolClient } = await import("@/main/pg-utils");
      const { getRows } = await import("@/main/table-data-rows");
      await withPoolClient(ctx.connectionId, async (client) => {
        await client.query("DROP TABLE IF EXISTS app.alias_shadow");
        await client.query(
          "CREATE TABLE app.alias_shadow (id INT PRIMARY KEY, name TEXT, label TEXT)",
        );
        await client.query(
          "INSERT INTO app.alias_shadow VALUES (1, 'b', 'z'), (2, 'a', 'y'), (3, 'c', 'x')",
        );
      });

      const result = await getRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "alias_shadow",
        page: 1,
        pageSize: 25,
        // "name" and "id" are aliases of other columns here; Sort and the
        // primary-key tie-breaker must still use the table's columns.
        query: {
          ...NO_QUERY,
          projection: "label AS name, name AS id",
          sort: "name",
        },
      });
      expect(result.rows).toEqual([
        { name: "y", id: "a" },
        { name: "z", id: "b" },
        { name: "x", id: "c" },
      ]);
    });

    it("breaks sort ties with composite primary-key columns", async () => {
      const { getRows } = await import("@/main/table-data-rows");
      const result = await getRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "order_items",
        page: 1,
        pageSize: 4,
        query: { ...NO_QUERY, sort: "quantity DESC" },
      });
      // quantity = (gs % 5) + 1 is 5 for gs = 4, 9, 14, 19 …; ties fall
      // back to (order_id, line_number) ascending.
      expect(result.rows.map((row) => [row.order_id, row.line_number])).toEqual(
        [
          [4, 1],
          [4, 2],
          [9, 1],
          [9, 2],
        ],
      );
    });

    it("handles quoted, mixed-case and reserved identifiers", async () => {
      const { withPoolClient } = await import("@/main/pg-utils");
      const { getRows } = await import("@/main/table-data-rows");
      await withPoolClient(ctx.connectionId, async (client) => {
        await client.query('DROP TABLE IF EXISTS app."MixedCase"');
        await client.query(
          'CREATE TABLE app."MixedCase" (id SERIAL PRIMARY KEY, "CreatedAt" DATE NOT NULL, "select" TEXT, "quote""col" TEXT)',
        );
        await client.query(
          `INSERT INTO app."MixedCase" ("CreatedAt", "select", "quote""col") VALUES ('2025-12-31', 'a', 'x'), ('2026-01-02', 'b', 'y'), ('2026-03-01', 'b', 'z')`,
        );
      });

      const result = await getRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "MixedCase",
        page: 1,
        pageSize: 25,
        query: {
          ...NO_QUERY,
          filter: `"CreatedAt" >= '2026-01-01' AND "select" = 'b'`,
          projection: `"quote""col" AS "Quote", "CreatedAt"`,
          sort: `"CreatedAt" DESC`,
        },
      });
      expect(result.totalCount).toBe(2);
      expect(result.rows.map((row) => row.Quote)).toEqual(["z", "y"]);
      expect(result.columns.map((column) => column.name)).toEqual([
        "Quote",
        "CreatedAt",
      ]);

      await expectDslFailure(
        getRows({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "MixedCase",
          page: 1,
          pageSize: 25,
          query: { ...NO_QUERY, sort: "createdat" },
        }),
        { field: "sort", code: "case-mismatch" },
      );
    });

    it("queries views without edit identity", async () => {
      const { getRows } = await import("@/main/table-data-rows");
      const result = await getRows({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "active_users",
        page: 1,
        pageSize: 3,
        query: { ...NO_QUERY, filter: "id < 10", sort: "id DESC" },
      });
      expect(result.totalCount).toBe(8);
      expect(result.rows.map((row) => row.id)).toEqual([9, 8, 6]);
      expect(result.primaryKey).toBeNull();
    });

    it("returns catalog columns with type families for completion", async () => {
      const { getQueryColumns } = await import("@/main/table-data-rows");
      const columns = await getQueryColumns({
        connectionId: ctx.connectionId,
        schema: "app",
        table: "users",
      });
      const families = Object.fromEntries(
        columns.map((column) => [column.name, column.family]),
      );
      expect(families).toMatchObject({
        id: "numeric",
        email: "text",
        role: "enum",
        role_history: "other",
        contact_email: "text",
        mailing_address: "other",
        is_verified: "boolean",
        score: "numeric",
        profile: "jsonb",
        tags: "other",
        external_id: "uuid",
        created_at: "temporal",
      });
      expect(
        columns.find((column) => column.name === "contact_email")?.typeName,
      ).toBe("email_text");
      expect(
        columns.find((column) => column.name === "role")?.enumLabels,
      ).toEqual(["admin", "editor", "viewer"]);
      expect(
        columns.find((column) => column.name === "email")?.enumLabels,
      ).toBeUndefined();
    });

    it("exports the active filter, projection and sort without pagination", async () => {
      const { exportData } = await import("@/main/table-data-export");
      const directory = createTempDir("pg-compass-dsl-export-");
      const filePath = path.join(directory, "users.csv");
      const sender = { send: () => undefined } as unknown as WebContents;

      const result = await exportData(
        {
          connectionId: ctx.connectionId,
          format: "csv",
          filePath,
          schema: "app",
          table: "users",
          query: {
            ...NO_QUERY,
            filter: "role = 'admin' AND id <= 30",
            projection: "id, display_name AS name",
            sort: "id DESC",
          },
        },
        sender,
      );

      expect(result.rowCount).toBe(10);
      const lines = fs.readFileSync(filePath, "utf8").trim().split("\n");
      expect(lines[0]).toBe("id,name");
      expect(lines[1]).toBe("30,User 30");
      expect(lines).toHaveLength(11);
    });

    it("exports only the Skip/Limit window, with excluded columns dropped", async () => {
      const { exportData } = await import("@/main/table-data-export");
      const directory = createTempDir("pg-compass-dsl-export-");
      const filePath = path.join(directory, "users.json");
      const sender = { send: () => undefined } as unknown as WebContents;

      const result = await exportData(
        {
          connectionId: ctx.connectionId,
          format: "json",
          filePath,
          schema: "app",
          table: "users",
          query: {
            ...NO_QUERY,
            filter: "id > 60",
            projection: "-profile",
            sort: "id",
            skip: "10",
            limit: "3",
          },
        },
        sender,
      );

      expect(result.rowCount).toBe(3);
      const exported = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
        id: number;
      }[];
      expect(exported.map((row) => row.id)).toEqual([71, 72, 73]);
      expect(exported[0]).not.toHaveProperty("profile");
    });

    it("rejects an invalid export query without writing a file", async () => {
      const { exportData } = await import("@/main/table-data-export");
      const directory = createTempDir("pg-compass-dsl-export-");
      const filePath = path.join(directory, "users.csv");
      const sender = { send: () => undefined } as unknown as WebContents;

      await expectDslFailure(
        exportData(
          {
            connectionId: ctx.connectionId,
            format: "csv",
            filePath,
            schema: "app",
            table: "users",
            query: { ...NO_QUERY, projection: "id, missing" },
          },
          sender,
        ),
        { field: "projection", code: "unknown-column" },
      );
      expect(fs.readdirSync(directory)).toEqual([]);
    });

    it("fails closed when the filtered column was dropped after preview", async () => {
      await resetDeleteTarget(ctx.connectionId);
      const { withPoolClient } = await import("@/main/pg-utils");
      const { deleteRows } = await import("@/main/table-data-write");
      await withPoolClient(ctx.connectionId, async (client) => {
        await client.query(
          "ALTER TABLE app.delete_target ADD COLUMN flag BOOLEAN",
        );
        await client.query("ALTER TABLE app.delete_target DROP COLUMN flag");
      });

      await expectDslFailure(
        deleteRows({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "delete_target",
          filter: "flag = TRUE",
        }),
        { field: "filter", code: "unknown-column" },
      );
      expect(await countDeleteTarget(ctx.connectionId)).toBe(5);
    });

    it("refuses to delete from a view", async () => {
      const { deleteRows } = await import("@/main/table-data-write");
      await expect(
        deleteRows({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "active_users",
          filter: "id = 1",
        }),
      ).rejects.toThrow(/only tables/i);
      const users = await usersQuery({ filter: "id = 1" });
      expect(users.totalCount).toBe(1);
    });

    it.each([
      "'; DROP TABLE users; --",
      "1 OR TRUE",
      "name); DELETE FROM users; --",
      `"name""; DROP TABLE users; --"`,
      "pg_sleep(10)",
      "(SELECT secret FROM credentials)",
    ])(
      "treats %s as a DSL error, or as a plain value when quoted",
      async (payload) => {
        await resetDeleteTarget(ctx.connectionId);
        const { getRows } = await import("@/main/table-data-rows");
        const { deleteRows } = await import("@/main/table-data-write");
        const quotedValue = `category = '${payload.replaceAll("'", "''")}'`;
        const rejectedAttempts = [
          { field: "filter", text: payload },
          { field: "filter", text: `category = ${payload}` },
          { field: "projection", text: payload },
          { field: "sort", text: payload },
        ];
        for (const attempt of rejectedAttempts) {
          await expectDslFailure(
            getRows({
              connectionId: ctx.connectionId,
              schema: "app",
              table: "delete_target",
              page: 1,
              pageSize: 25,
              query: { ...NO_QUERY, [attempt.field]: attempt.text },
            }),
            { field: attempt.field },
          );
        }
        const asValue = await getRows({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "delete_target",
          page: 1,
          pageSize: 25,
          query: { ...NO_QUERY, filter: quotedValue },
        });
        expect(asValue.totalCount).toBe(0);

        const deletedAsValue = await deleteRows({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "delete_target",
          filter: quotedValue,
        });
        expect(deletedAsValue.deletedCount).toBe(0);
        await expectDslFailure(
          deleteRows({
            connectionId: ctx.connectionId,
            schema: "app",
            table: "delete_target",
            filter: payload,
          }),
          { field: "filter" },
        );
        expect(await countDeleteTarget(ctx.connectionId)).toBe(5);
      },
    );

    describe("query DSL JSON paths", () => {
      const DOCS = [
        {
          id: 1,
          doc: {
            status: "active",
            count: 10,
            tags: ["urgent", "x"],
            items: [{ sku: "AB-1" }],
            userId: "u1",
            meta: { source: "web" },
            deleted_at: null,
            "Weird key": 1,
            名前: "x",
          },
          settings: { theme: "dark" },
        },
        {
          id: 2,
          doc: {
            status: "inactive",
            count: "50",
            tags: ["x"],
            items: [{ sku: "cd-2" }],
            meta: { source: "api" },
          },
          settings: { theme: "light" },
        },
        {
          id: 3,
          doc: {
            status: "active",
            count: 3.5,
            flag: true,
            items: [],
            deleted_at: "2026-01-01",
          },
          settings: null,
        },
        { id: 4, doc: { status: "10", count: 10.0 }, settings: null },
        { id: 5, doc: null, settings: null },
        { id: 6, doc: [1, 2], settings: null },
      ];

      beforeAll(async () => {
        const { withPoolClient } = await import("@/main/pg-utils");
        await withPoolClient(ctx.connectionId, async (client) => {
          await client.query("DROP TABLE IF EXISTS app.json_docs");
          await client.query("DROP DOMAIN IF EXISTS app.settings_doc");
          await client.query("CREATE DOMAIN app.settings_doc AS jsonb");
          await client.query(
            "CREATE TABLE app.json_docs (id INT PRIMARY KEY, doc JSONB, raw JSON, settings app.settings_doc)",
          );
          for (const row of DOCS) {
            const doc = row.doc === null ? null : JSON.stringify(row.doc);
            const settings =
              row.settings === null ? null : JSON.stringify(row.settings);
            await client.query(
              "INSERT INTO app.json_docs VALUES ($1, $2::jsonb, $2::json, $3::jsonb)",
              [row.id, doc, settings],
            );
          }
        });
      });

      async function docsQuery(
        query: Partial<typeof NO_QUERY>,
        page = 1,
        pageSize = 25,
      ) {
        const { getRows } = await import("@/main/table-data-rows");
        return getRows({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "json_docs",
          page,
          pageSize,
          query: { ...NO_QUERY, ...query },
        });
      }

      async function matchingIds(filter: string): Promise<number[]> {
        const result = await docsQuery({ filter });
        return result.rows.map((row) => row.id as number);
      }

      it.each([
        ["doc.status = 'active'", [1, 3]],
        ["doc.count = 10", [1, 4]],
        ["doc.status = '10'", [4]],
        ["doc.status = 10", []],
        ["doc.status != 'active'", [2, 4]],
        ["doc.status IN ('inactive', '10')", [2, 4]],
        ["doc.flag = TRUE", [3]],
      ])("compares typed JSON values: %s", async (filter, ids) => {
        expect(await matchingIds(filter)).toEqual(ids);
      });

      it.each([
        ["doc.count > 5", [1, 4]],
        ["doc.count <= 3.5", [3]],
        ["doc.status > 'b'", [2]],
      ])(
        "orders only values of the literal's JSON type: %s",
        async (filter, ids) => {
          expect(await matchingIds(filter)).toEqual(ids);
        },
      );

      it("treats a missing key and JSON null as NULL", async () => {
        expect(await matchingIds("doc.deleted_at IS NULL")).toEqual([
          1, 2, 4, 5, 6,
        ]);
        expect(await matchingIds("doc.deleted_at IS NOT NULL")).toEqual([3]);
        expect(await matchingIds("doc IS NULL")).toEqual([5]);
      });

      it("follows array indexes and matches string patterns", async () => {
        expect(await matchingIds("doc.items.0.sku ILIKE 'ab%'")).toEqual([1]);
        expect(await matchingIds("doc.tags.0 = 'urgent'")).toEqual([1]);
        expect(await matchingIds("doc.1 = 2")).toEqual([6]);
        // Numbers never match a pattern, even when their text would.
        expect(await matchingIds("doc.count LIKE '1%'")).toEqual([]);
      });

      it("keeps keys case-sensitive and supports quoted keys", async () => {
        expect(await matchingIds("doc.userId = 'u1'")).toEqual([1]);
        expect(await matchingIds("doc.userid = 'u1'")).toEqual([]);
        expect(await matchingIds(`doc."Weird key" = 1`)).toEqual([1]);
        expect(await matchingIds(`doc."名前" = 'x'`)).toEqual([1]);
      });

      it("supports CONTAINS and HAS on columns and paths", async () => {
        expect(
          await matchingIds(`doc CONTAINS '{"status": "active"}'`),
        ).toEqual([1, 3]);
        expect(
          await matchingIds(`doc.meta CONTAINS '{"source": "api"}'`),
        ).toEqual([2]);
        expect(await matchingIds(`doc.tags CONTAINS '["x"]'`)).toEqual([1, 2]);
        expect(await matchingIds("doc.tags HAS 'urgent'")).toEqual([1]);
        expect(await matchingIds("doc HAS 'flag'")).toEqual([3]);
      });

      it("gives json columns the same features through jsonb", async () => {
        expect(await matchingIds("raw.status = 'active'")).toEqual([1, 3]);
        expect(await matchingIds(`raw CONTAINS '{"flag": true}'`)).toEqual([3]);
        // Whole-document equality ignores key order and whitespace.
        expect(
          await matchingIds(`raw = '{ "count": 10.0, "status": "10" }'`),
        ).toEqual([4]);
        // SQL NULLs (no "count" in the array row) sort first when descending.
        const sorted = await docsQuery({
          filter: "raw IS NOT NULL",
          sort: "raw.count DESC",
        });
        expect(sorted.rows.map((row) => row.id)).toEqual([6, 1, 4, 3, 2]);
      });

      it("supports paths on domains over jsonb", async () => {
        expect(await matchingIds("settings.theme = 'dark'")).toEqual([1]);
      });

      it("sorts by a path with paging, Skip/Limit counts and edit identity", async () => {
        const query = {
          filter: "doc.status IS NOT NULL",
          sort: "doc.count DESC",
          skip: "1",
          limit: "3",
        };
        // Numbers sort above strings in jsonb order; 10 and 10.0 tie and
        // fall back to the primary key.
        const first = await docsQuery(query, 1, 2);
        const second = await docsQuery(query, 2, 2);
        expect(first.totalCount).toBe(3);
        expect(first.rows.map((row) => row.id)).toEqual([4, 3]);
        expect(second.rows.map((row) => row.id)).toEqual([2]);
        expect(first.primaryKey).toEqual(["id"]);
      });

      it("projects paths as jsonb values named as typed", async () => {
        const result = await docsQuery({
          filter: "id <= 2",
          projection: "id, doc.status, doc.items.0 AS first",
          sort: "id",
        });
        expect(result.rows).toEqual([
          { id: 1, "doc.status": "active", first: { sku: "AB-1" } },
          { id: 2, "doc.status": "inactive", first: { sku: "cd-2" } },
        ]);
        expect(result.columns.map((column) => column.dataType)).toEqual([
          "int4",
          "jsonb",
          "jsonb",
        ]);
        expect(result.primaryKey).toBeNull();
      });

      it("previews and exports path queries with every parameter", async () => {
        const { exportData, previewQuerySql } =
          await import("@/main/table-data-export");
        const query = {
          ...NO_QUERY,
          filter: "doc.status = 'active'",
          projection: "id, doc.count AS count",
          sort: "doc.count DESC",
          limit: "5",
        };
        const preview = await previewQuerySql({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "json_docs",
          query,
        });
        expect(preview).toEqual({
          sql: [
            'SELECT "id", ("doc" -> $3::text) AS "count"',
            'FROM "app"."json_docs"',
            'WHERE ("doc" -> $1::text) = to_jsonb($2::text)',
            'ORDER BY ("app"."json_docs"."doc" -> $4::text) DESC, "app"."json_docs"."id" ASC',
            "LIMIT $5",
          ].join("\n"),
          values: ["status", "active", "count", "count", 5],
        });

        const directory = createTempDir("pg-compass-dsl-json-export-");
        const filePath = path.join(directory, "docs.json");
        const sender = { send: () => undefined } as unknown as WebContents;
        const result = await exportData(
          {
            connectionId: ctx.connectionId,
            format: "json",
            filePath,
            schema: "app",
            table: "json_docs",
            query,
          },
          sender,
        );
        expect(result.rowCount).toBe(2);
        expect(JSON.parse(fs.readFileSync(filePath, "utf8"))).toEqual([
          { id: 1, count: 10 },
          { id: 3, count: 3.5 },
        ]);
      });

      it("deletes rows matching a path filter", async () => {
        const { withPoolClient } = await import("@/main/pg-utils");
        const { deleteRows } = await import("@/main/table-data-write");
        await withPoolClient(ctx.connectionId, async (client) => {
          await client.query("DROP TABLE IF EXISTS app.json_delete_target");
          await client.query(
            "CREATE TABLE app.json_delete_target (id SERIAL PRIMARY KEY, doc JSONB)",
          );
          await client.query(
            `INSERT INTO app.json_delete_target (doc) VALUES ('{"kind": "temp"}'), ('{"kind": "temp"}'), ('{"kind": "keep"}'), (NULL)`,
          );
        });

        const result = await deleteRows({
          connectionId: ctx.connectionId,
          schema: "app",
          table: "json_delete_target",
          filter: "doc.kind = 'temp'",
        });
        expect(result.deletedCount).toBe(2);
      });

      it("samples object keys at columns and paths for completion", async () => {
        const { getJsonKeys } = await import("@/main/table-data-rows");
        const keysAt = (
          column: string,
          path: { kind: "key"; value: string }[] | [] = [],
        ) =>
          getJsonKeys({
            connectionId: ctx.connectionId,
            schema: "app",
            table: "json_docs",
            column,
            path,
          });

        // Collation decides the order, so compare as sets.
        expect([...(await keysAt("doc"))].sort()).toEqual(
          [
            "Weird key",
            "count",
            "deleted_at",
            "flag",
            "items",
            "meta",
            "status",
            "tags",
            "userId",
            "名前",
          ].sort(),
        );
        expect(await keysAt("doc", [{ kind: "key", value: "meta" }])).toEqual([
          "source",
        ]);
        expect(await keysAt("raw", [{ kind: "key", value: "meta" }])).toEqual([
          "source",
        ]);
        expect(await keysAt("settings")).toEqual(["theme"]);
        // Arrays and scalars at the path contribute nothing.
        expect(await keysAt("doc", [{ kind: "key", value: "tags" }])).toEqual(
          [],
        );
        expect(
          await keysAt("doc", [
            { kind: "key", value: "x'); DROP TABLE t; --" },
          ]),
        ).toEqual([]);
        await expect(keysAt("id")).rejects.toThrow(/not a json or jsonb/);
        await expect(keysAt("missing")).rejects.toThrow(/not a json or jsonb/);
      });

      it("rejects paths on non-JSON columns before querying", async () => {
        await expectDslFailure(docsQuery({ filter: "id.a = 1" }), {
          field: "filter",
          code: "path-not-supported",
        });
        await expectDslFailure(docsQuery({ filter: "doc CONTAINS '{a}'" }), {
          field: "filter",
          code: "invalid-json",
        });
      });

      it.each([
        `x'); DROP TABLE app.json_docs; --`,
        "$1",
        "back\\slash",
        `quote""s`,
      ])("keeps the key %s a parameter in every field", async (key) => {
        const result = await docsQuery({
          filter: `doc."${key}" IS NULL`,
          projection: `id, doc."${key}" AS k`,
          sort: `doc."${key}"`,
        });
        expect(result.totalCount).toBe(6);
        expect(await matchingIds("id > 0")).toHaveLength(6);
      });
    });
  });
}
