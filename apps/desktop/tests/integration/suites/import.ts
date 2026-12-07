import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { WebContents } from "electron";
import { createTempDir } from "../../support/store";
import { type IntegrationContext } from "./context";

export function registerImportTests(ctx: IntegrationContext) {
  // -----------------------------------------------------------------------
  // importData (CSV / JSON → INSERT, one transaction)
  // -----------------------------------------------------------------------

  describe("importData", () => {
    const noopSender = { send: () => undefined } as unknown as WebContents;
    let importDir = "";

    function writeImportFile(name: string, content: string): string {
      importDir ||= createTempDir(`pg-compass-${ctx.label}-import-`);
      const filePath = path.join(importDir, name);
      fs.writeFileSync(filePath, content, "utf-8");
      return filePath;
    }

    async function countRows(schema: string, table: string): Promise<number> {
      const { withPoolClient, quoteIdent } = await import("@/main/pg-utils");
      return withPoolClient(ctx.connectionId, async (c) => {
        const r = await c.query<{ count: string }>(
          `SELECT count(*) AS count FROM ${quoteIdent(schema)}.${quoteIdent(table)}`,
        );
        return Number.parseInt(r.rows[0]!.count, 10);
      });
    }

    async function findNoteBodies(bodies: string[]): Promise<string[]> {
      const { withPoolClient } = await import("@/main/pg-utils");
      return withPoolClient(ctx.connectionId, async (c) => {
        const r = await c.query<{ body: string }>(
          "SELECT body FROM app.notes WHERE body = ANY($1) ORDER BY body",
          [bodies],
        );
        return r.rows.map((row) => row.body);
      });
    }

    it("imports a CSV file into a table", async () => {
      const { importData } = await import("@/main/table-data-import");
      const before = await countRows("app", "notes");
      const filePath = writeImportFile(
        "notes.csv",
        'body\n"first, with comma"\n"second\nwith newline"\n',
      );
      const result = await importData(
        {
          connectionId: ctx.connectionId,
          schema: "app",
          table: "notes",
          filePath,
          format: "csv",
          operationId: "csv-happy",
        },
        noopSender,
      );
      expect(result.insertedCount).toBe(2);
      expect(await countRows("app", "notes")).toBe(before + 2);
      expect(
        await findNoteBodies(["first, with comma", "second\nwith newline"]),
      ).toEqual(["first, with comma", "second\nwith newline"]);
    });

    it("imports a JSON array of objects", async () => {
      const { importData } = await import("@/main/table-data-import");
      const before = await countRows("app", "notes");
      const filePath = writeImportFile(
        "notes.json",
        JSON.stringify([{ body: "json-a" }, { body: "json-b" }]),
      );
      const result = await importData(
        {
          connectionId: ctx.connectionId,
          schema: "app",
          table: "notes",
          filePath,
          format: "json",
          operationId: "json-happy",
        },
        noopSender,
      );
      expect(result.insertedCount).toBe(2);
      expect(await countRows("app", "notes")).toBe(before + 2);
    });

    it("imports a single top-level JSON object", async () => {
      const { importData } = await import("@/main/table-data-import");
      const before = await countRows("app", "notes");
      const filePath = writeImportFile(
        "single-note.json",
        JSON.stringify({ body: "single-json-row" }),
      );
      const result = await importData(
        {
          connectionId: ctx.connectionId,
          schema: "app",
          table: "notes",
          filePath,
          format: "json",
          operationId: "json-single",
        },
        noopSender,
      );
      expect(result.insertedCount).toBe(1);
      expect(await countRows("app", "notes")).toBe(before + 1);
    });

    async function readTypedUser(email: string) {
      const { withPoolClient } = await import("@/main/pg-utils");
      return withPoolClient(ctx.connectionId, async (c) => {
        const r = await c.query(
          `SELECT login_count, is_verified, profile, role, tags, profile_note
           FROM app.users WHERE email = $1`,
          [email],
        );
        return r.rows[0] as Record<string, unknown>;
      });
    }

    it("lets Postgres type CSV text, and imports an empty cell as NULL", async () => {
      const { importData } = await import("@/main/table-data-import");
      const filePath = writeImportFile(
        "typed.csv",
        [
          "email,display_name,login_count,is_verified,profile,role,tags,profile_note",
          'typed-csv@example.com,Typed CSV,42,true,"{""a"":1}",admin,"{x,y}",',
        ].join("\n"),
      );
      await importData(
        {
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          filePath,
          format: "csv",
          operationId: "typed-csv",
        },
        noopSender,
      );
      expect(await readTypedUser("typed-csv@example.com")).toEqual({
        login_count: 42,
        is_verified: true,
        profile: { a: 1 },
        role: "admin",
        tags: ["x", "y"],
        profile_note: null,
      });
    });

    it("imports JSON numbers, booleans, objects and null into typed columns", async () => {
      const { importData } = await import("@/main/table-data-import");
      const filePath = writeImportFile(
        "typed.json",
        JSON.stringify([
          {
            email: "typed-json@example.com",
            display_name: "Typed JSON",
            login_count: 42,
            is_verified: true,
            profile: { a: 1 },
            role: "admin",
            profile_note: null,
          },
        ]),
      );
      await importData(
        {
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          filePath,
          format: "json",
          operationId: "typed-json",
        },
        noopSender,
      );
      expect(await readTypedUser("typed-json@example.com")).toEqual({
        login_count: 42,
        is_verified: true,
        profile: { a: 1 },
        role: "admin",
        tags: [],
        profile_note: null,
      });
    });

    it("preserves bigint precision during a streamed JSON import", async () => {
      const { importData } = await import("@/main/table-data-import");
      const { withPoolClient } = await import("@/main/pg-utils");
      const filePath = writeImportFile(
        "precise.json",
        '[{"email":"precise-import@example.com","display_name":"Precise Import","balance_cents":9007199254740993}]',
      );
      await importData(
        {
          connectionId: ctx.connectionId,
          schema: "app",
          table: "users",
          filePath,
          format: "json",
          operationId: "precise-number",
        },
        noopSender,
      );
      const stored = await withPoolClient(ctx.connectionId, async (client) =>
        client.query<{ balance_cents: string }>(
          "SELECT balance_cents::text AS balance_cents FROM app.users WHERE email = $1",
          ["precise-import@example.com"],
        ),
      );
      expect(stored.rows[0]!.balance_cents).toBe("9007199254740993");
    });

    it("rolls back every batch when a later batch violates a constraint", async () => {
      const { importData } = await import("@/main/table-data-import");
      const before = await countRows("app", "notes");
      const unhandledRejections: unknown[] = [];
      const onUnhandledRejection = (reason: unknown) => {
        unhandledRejections.push(reason);
      };
      process.on("unhandledRejection", onUnhandledRejection);
      // 1500 rows span two batches (batch size 1000 for one column). The bad
      // NULL body sits in the second batch, so a rollback must also wipe the
      // first, already-inserted batch.
      const rows: { body: string | null }[] = Array.from(
        { length: 1_500 },
        (_, i) => ({ body: `row-${String(i)}` }),
      );
      rows[1_200] = { body: null };
      const filePath = writeImportFile("bad.json", JSON.stringify(rows));
      try {
        await expect(
          importData(
            {
              connectionId: ctx.connectionId,
              schema: "app",
              table: "notes",
              filePath,
              format: "json",
              operationId: "rollback",
            },
            noopSender,
          ),
        ).rejects.toThrow(/null|violates/i);
        await new Promise<void>((resolve) => setImmediate(resolve));
      } finally {
        process.off("unhandledRejection", onUnhandledRejection);
      }
      expect(await countRows("app", "notes")).toBe(before);
      expect(unhandledRejections).toEqual([]);
    });

    it("commits a large import across multiple batches atomically", async () => {
      const { importData } = await import("@/main/table-data-import");
      const before = await countRows("app", "notes");
      const rows = Array.from({ length: 2_500 }, (_, i) => ({
        body: `bulk-${String(i)}`,
      }));
      const filePath = writeImportFile("bulk.json", JSON.stringify(rows));
      const result = await importData(
        {
          connectionId: ctx.connectionId,
          schema: "app",
          table: "notes",
          filePath,
          format: "json",
          operationId: "large",
        },
        noopSender,
      );
      expect(result.insertedCount).toBe(2_500);
      expect(await countRows("app", "notes")).toBe(before + 2_500);
    });

    it("treats a header-only CSV as zero rows", async () => {
      const { importData } = await import("@/main/table-data-import");
      const before = await countRows("app", "notes");
      const filePath = writeImportFile("header-only.csv", "body\n");
      const result = await importData(
        {
          connectionId: ctx.connectionId,
          schema: "app",
          table: "notes",
          filePath,
          format: "csv",
          operationId: "header-only",
        },
        noopSender,
      );
      expect(result.insertedCount).toBe(0);
      expect(await countRows("app", "notes")).toBe(before);
    });

    it("rejects an empty CSV file", async () => {
      const { importData } = await import("@/main/table-data-import");
      const filePath = writeImportFile("empty.csv", "");
      await expect(
        importData(
          {
            connectionId: ctx.connectionId,
            schema: "app",
            table: "notes",
            filePath,
            format: "csv",
            operationId: "empty",
          },
          noopSender,
        ),
      ).rejects.toThrow(/empty/i);
    });

    it("rejects imports when read-only mode is on", async () => {
      const { importData } = await import("@/main/table-data-import");
      const { updateSettings } = await import("@/main/settings-store");
      const filePath = writeImportFile(
        "ro.json",
        JSON.stringify([{ body: "x" }]),
      );
      updateSettings({ general: { readOnlyMode: true } });
      try {
        await expect(
          importData(
            {
              connectionId: ctx.connectionId,
              schema: "app",
              table: "notes",
              filePath,
              format: "json",
              operationId: "read-only",
            },
            noopSender,
          ),
        ).rejects.toThrow(/read-only/i);
      } finally {
        updateSettings({ general: { readOnlyMode: false } });
      }
    });

    it("quotes a hostile CSV header and leaves the table intact", async () => {
      const { importData } = await import("@/main/table-data-import");
      const before = await countRows("app", "injection_target");
      // The header names the real (quoted) column; the comma/quotes force CSV
      // quoting, and quoteIdent must keep the identifier safe.
      const filePath = writeImportFile(
        "inject.csv",
        '"evil""col; DROP TABLE x; --"\nsafe-import\n',
      );
      const result = await importData(
        {
          connectionId: ctx.connectionId,
          schema: "app",
          table: "injection_target",
          filePath,
          format: "csv",
          operationId: "hostile-header",
        },
        noopSender,
      );
      expect(result.insertedCount).toBe(1);
      expect(await countRows("app", "injection_target")).toBe(before + 1);
    });
  });
}
