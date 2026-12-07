import { describe, expect, it } from "vitest";
import {
  validateBackupCancelInput,
  validateBackupCreateInput,
  validateBackupRestoreInput,
} from "@/main/ipc-validation/backup";
import {
  validateConnectionInput,
  validateSchemaDiagramParams,
} from "@/main/ipc-validation/connections";
import {
  validateImportOpenDialogOptions,
  validateSaveDialogOptions,
} from "@/main/ipc-validation/dialogs";
import {
  validateExportDataParams,
  validateImportDataParams,
} from "@/main/ipc-validation/import-export";
import {
  validateCreateRoleInput,
  validateDropRoleInput,
  validateMembershipInput,
  validateRolesSnapshotInput,
  validateSetDbAccessLevelInput,
  validateTableRestrictionInput,
} from "@/main/ipc-validation/roles";
import { validateSettingsPatch } from "@/main/ipc-validation/settings";
import {
  validateShellResizeInput,
  validateShellSessionInput,
  validateShellWriteInput,
} from "@/main/ipc-validation/shell";
import {
  validateGetJsonKeysParams,
  validateGetRowsParams,
  validatePreviewQuerySqlParams,
} from "@/main/ipc-validation/table-query";
import {
  validateDeleteRowParams,
  validateDeleteRowsParams,
  validateInsertRowParams,
  validateUpdateCellParams,
  validateUpdateRowParams,
} from "@/main/ipc-validation/table-write";
import { validateSetTriggerEnabledInput } from "@/main/ipc-validation/triggers";

describe("IPC runtime validation", () => {
  it("accepts schema diagram params and rejects malformed schema lists", () => {
    const params = { connectionId: "c1", schemas: ["public", "app"] };
    expect(validateSchemaDiagramParams(params)).toBe(params);
    expect(
      validateSchemaDiagramParams({ connectionId: "c1", schemas: [] }),
    ).toEqual({
      connectionId: "c1",
      schemas: [],
    });

    expect(() =>
      validateSchemaDiagramParams({ connectionId: "c1", schemas: "public" }),
    ).toThrow(/schemas must be an array/);
    expect(() =>
      validateSchemaDiagramParams({ connectionId: "c1", schemas: [""] }),
    ).toThrow(/schemas\[0\]/);
    expect(() =>
      validateSchemaDiagramParams({ connectionId: "c1", schemas: ["a\0b"] }),
    ).toThrow(/NUL/);
    expect(() =>
      validateSchemaDiagramParams({
        connectionId: "c1",
        schemas: ["x".repeat(64)],
      }),
    ).toThrow(/63-byte/);
    expect(() =>
      validateSchemaDiagramParams({
        connectionId: "c1",
        schemas: Array.from({ length: 10_001 }, (_, index) => `s${index}`),
      }),
    ).toThrow(/at most 10000/);
    expect(() =>
      validateSchemaDiagramParams({
        connectionId: "c1",
        schemas: [],
        extra: 1,
      }),
    ).toThrow(/extra is not allowed/);
  });

  it("accepts a valid connection and rejects an invalid port", () => {
    const connection = {
      label: "Local",
      favourite: false,
      mode: "fields" as const,
      fields: {
        host: "localhost",
        port: 5432,
        database: "postgres",
        user: "postgres",
        password: "",
      },
    };

    expect(validateConnectionInput(connection)).toBe(connection);
    expect(() =>
      validateConnectionInput({
        ...connection,
        fields: { ...connection.fields, port: 70_000 },
      }),
    ).toThrow(/port/);

    expect(() =>
      validateConnectionInput({ ...connection, unexpected: true }),
    ).toThrow(/unexpected/);
  });

  it("rejects payloads for the inactive connection mode", () => {
    expect(() =>
      validateConnectionInput({
        label: "URI",
        favourite: false,
        mode: "uri",
        uri: "postgres://localhost/postgres",
        fields: { arbitrary: "payload" },
      }),
    ).toThrow(/fields is not allowed/);

    expect(() =>
      validateConnectionInput({
        label: "Fields",
        favourite: false,
        mode: "fields",
        uri: "postgres://unexpected",
        fields: {
          host: "localhost",
          port: 5432,
          database: "postgres",
          user: "postgres",
          password: "",
        },
      }),
    ).toThrow(/uri is not allowed/);
  });

  it("bounds pagination values", () => {
    expect(() =>
      validateGetRowsParams({
        connectionId: "connection",
        schema: "public",
        table: "users",
        page: 1,
        pageSize: 101,
        query: { filter: "", projection: "", sort: "", skip: "", limit: "" },
      }),
    ).toThrow(/pageSize/);
  });

  it("accepts JSON key requests with bounded key and index segments", () => {
    const params = {
      connectionId: "connection",
      schema: "public",
      table: "docs",
      column: "payload",
      path: [
        { kind: "key", value: "items" },
        { kind: "index", value: 0 },
        { kind: "key", value: " " },
      ],
    };
    expect(validateGetJsonKeysParams(params)).toBe(params);
    expect(validateGetJsonKeysParams({ ...params, path: [] })).toEqual({
      ...params,
      path: [],
    });
    expect(() =>
      validateGetJsonKeysParams({
        ...params,
        path: [{ kind: "index", value: -1 }],
      }),
    ).toThrow(/path\[0\]\.value/);
    expect(() =>
      validateGetJsonKeysParams({
        ...params,
        path: [{ kind: "sql", value: "1; DROP" }],
      }),
    ).toThrow(/kind/);
    expect(() =>
      validateGetJsonKeysParams({
        ...params,
        path: [{ kind: "key", value: "a", extra: true }],
      }),
    ).toThrow(/extra/);
    expect(() =>
      validateGetJsonKeysParams({
        ...params,
        path: Array.from({ length: 17 }, () => ({ kind: "key", value: "k" })),
      }),
    ).toThrow(/16 segments/);
    expect(() => validateGetJsonKeysParams({ ...params, column: "" })).toThrow(
      /column/,
    );
  });

  it("requires a well-formed Data-tab query and rejects the old whereClause", () => {
    const base = {
      connectionId: "connection",
      schema: "public",
      table: "users",
      page: 1,
      pageSize: 25,
    };
    const query = {
      filter: "id > 1",
      projection: "",
      sort: "",
      skip: "",
      limit: "10",
    };
    expect(validateGetRowsParams({ ...base, query })).toMatchObject({ query });
    expect(() => validateGetRowsParams(base)).toThrow(/getRows.query/);
    expect(() =>
      validateGetRowsParams({ ...base, query: { ...query, sort: 1 } }),
    ).toThrow(/getRows.query.sort must be a string/);
    expect(() =>
      validateGetRowsParams({ ...base, query: { ...query, sql: "x" } }),
    ).toThrow(/getRows.query.sql is not allowed/);
    expect(() =>
      validateGetRowsParams({ ...base, query, whereClause: "TRUE" }),
    ).toThrow(/whereClause is not allowed/);
  });

  it("validates SQL preview params", () => {
    const params = {
      connectionId: "connection",
      schema: "app",
      table: "users",
      query: { filter: "", projection: "", sort: "", skip: "1", limit: "" },
    };
    expect(validatePreviewQuerySqlParams(params)).toBe(params);
    expect(() =>
      validatePreviewQuerySqlParams({ ...params, query: undefined }),
    ).toThrow(/previewQuerySql.query must be an object/);
    expect(() =>
      validatePreviewQuerySqlParams({ ...params, sql: "SELECT 1" }),
    ).toThrow(/previewQuerySql.sql is not allowed/);
  });

  it("accepts a single-row delete only with a matching primary key", () => {
    const base = { connectionId: "connection", schema: "app", table: "t" };
    expect(
      validateDeleteRowParams({ ...base, pkColumns: ["id"], pkValues: [1] }),
    ).toMatchObject({ pkValues: [1] });
    expect(() =>
      validateDeleteRowParams({ ...base, pkColumns: [], pkValues: [] }),
    ).toThrow(/deleteRow.pkColumns must not be empty/);
    expect(() =>
      validateDeleteRowParams({ ...base, pkColumns: ["id"], pkValues: [] }),
    ).toThrow(/deleteRow.pkValues must match/);
    expect(() =>
      validateDeleteRowParams({
        ...base,
        pkColumns: ["id"],
        pkValues: [1],
        filter: "TRUE",
      }),
    ).toThrow(/filter is not allowed/);
  });

  it("accepts a delete filter string and nothing else", () => {
    const base = { connectionId: "connection", schema: "app", table: "t" };
    expect(validateDeleteRowsParams({ ...base, filter: "" })).toMatchObject({
      filter: "",
    });
    expect(() => validateDeleteRowsParams(base)).toThrow(
      /deleteRows.filter must be a string/,
    );
    expect(() =>
      validateDeleteRowsParams({ ...base, filter: "", whereClause: "TRUE" }),
    ).toThrow(/whereClause is not allowed/);
  });

  it("only accepts an export query together with schema and table", () => {
    const query = {
      filter: "",
      projection: "id",
      sort: "",
      skip: "",
      limit: "",
    };
    expect(
      validateExportDataParams({
        connectionId: "connection",
        format: "csv",
        filePath: "export.csv",
        schema: "public",
        table: "users",
        query,
      }),
    ).toMatchObject({ query });
    expect(() =>
      validateExportDataParams({
        connectionId: "connection",
        format: "csv",
        filePath: "export.csv",
        sql: "SELECT 1",
        query,
      }),
    ).toThrow(/cannot be combined with sql/);
  });

  it("requires export source fields to be mutually exclusive", () => {
    expect(() =>
      validateExportDataParams({
        connectionId: "connection",
        format: "csv",
        filePath: "export.csv",
        schema: "public",
        table: "users",
        sql: "SELECT * FROM users",
      }),
    ).toThrow(/either sql or both schema and table/);

    expect(() =>
      validateExportDataParams({
        connectionId: "connection",
        format: "csv",
        filePath: "export.csv",
        table: "users",
        sql: "SELECT * FROM users",
      }),
    ).toThrow(/either sql or both schema and table/);

    expect(() =>
      validateExportDataParams({
        connectionId: "connection",
        format: "csv",
        filePath: "export.csv",
        table: "users",
      }),
    ).toThrow(/either sql or both schema and table/);
  });

  it("requires primary-key columns and values to align", () => {
    expect(() =>
      validateUpdateRowParams({
        connectionId: "connection",
        schema: "public",
        table: "users",
        pkColumns: ["id"],
        pkValues: [],
        changes: [
          {
            column: "name",
            pgCast: "text",
            newValue: "Ada",
            setNull: false,
          },
        ],
      }),
    ).toThrow(/pkValues/);

    expect(() =>
      validateUpdateRowParams({
        connectionId: "connection",
        schema: "public",
        table: "users",
        pkColumns: [],
        pkValues: [],
        changes: [
          {
            column: "name",
            pgCast: "text",
            newValue: "Ada",
            setNull: false,
          },
        ],
      }),
    ).toThrow(/pkColumns/);
  });

  describe("row location (tables without a primary key)", () => {
    const hash = "a".repeat(64);
    const cell = {
      connectionId: "connection",
      schema: "app",
      table: "notes",
      pkColumns: [],
      pkValues: [],
      column: "body",
      pgCast: "text",
      newValue: "x",
      setNull: false,
    };
    const change = {
      column: "body",
      pgCast: "text",
      newValue: "x",
      setNull: false,
    };

    it("accepts a ctid and content hash in place of a primary key", () => {
      const rowLocation = { ctid: "(4294967295,65535)", rowHash: hash };
      expect(validateUpdateCellParams({ ...cell, rowLocation })).toMatchObject({
        rowLocation,
      });
      expect(
        validateUpdateRowParams({
          connectionId: "connection",
          schema: "app",
          table: "notes",
          pkColumns: [],
          pkValues: [],
          rowLocation,
          changes: [change],
        }),
      ).toMatchObject({ rowLocation });
    });

    it.each([
      ["0,1"],
      ["(0,1); DROP TABLE x"],
      ["(-1,1)"],
      ["(0, 1)"],
      ["(12345678901,1)"],
      ["(0,123456)"],
      [""],
    ])("rejects the ctid %j", (ctid) => {
      expect(() =>
        validateUpdateCellParams({
          ...cell,
          rowLocation: { ctid, rowHash: hash },
        }),
      ).toThrow(/rowLocation.ctid/);
    });

    it("rejects a hash that is not a lowercase SHA-256 hex digest", () => {
      for (const rowHash of ["A".repeat(64), "a".repeat(63), "g".repeat(64)]) {
        expect(() =>
          validateUpdateCellParams({
            ...cell,
            rowLocation: { ctid: "(0,1)", rowHash },
          }),
        ).toThrow(/rowLocation.rowHash/);
      }
    });

    it("rejects a malformed location object", () => {
      expect(() =>
        validateUpdateCellParams({ ...cell, rowLocation: "(0,1)" }),
      ).toThrow(/rowLocation must be an object/);
      expect(() =>
        validateUpdateCellParams({
          ...cell,
          rowLocation: { ctid: "(0,1)", rowHash: hash, tableoid: 1 },
        }),
      ).toThrow(/tableoid is not allowed/);
    });

    it("rejects a primary key and a location together", () => {
      expect(() =>
        validateUpdateCellParams({
          ...cell,
          pkColumns: ["id"],
          pkValues: [1],
          rowLocation: { ctid: "(0,1)", rowHash: hash },
        }),
      ).toThrow(/not both/);
    });

    it("never accepts a location for a single-row delete", () => {
      expect(() =>
        validateDeleteRowParams({
          connectionId: "connection",
          schema: "app",
          table: "notes",
          pkColumns: [],
          pkValues: [],
          rowLocation: { ctid: "(0,1)", rowHash: hash },
        }),
      ).toThrow(/rowLocation is not allowed/);
    });
  });

  it("validates import params and the open-file dialog options", () => {
    const importParams = {
      connectionId: "connection",
      schema: "app",
      table: "users",
      filePath: "/tmp/data.csv",
      format: "csv" as const,
      operationId: "import-1",
    };
    expect(validateImportDataParams(importParams)).toBe(importParams);
    expect(() =>
      validateImportDataParams({ ...importParams, format: "xml" }),
    ).toThrow(/format/);

    const openOptions = { purpose: "import" as const, title: "Import" };
    expect(validateImportOpenDialogOptions(openOptions)).toBe(openOptions);
    expect(() =>
      validateImportOpenDialogOptions({ purpose: "export" }),
    ).toThrow(/purpose/);
  });

  it("validates insert-row params (allows empty changes, rejects bad shapes)", () => {
    const base = {
      connectionId: "connection",
      schema: "app",
      table: "users",
    };
    expect(validateInsertRowParams({ ...base, changes: [] })).toEqual({
      ...base,
      changes: [],
    });
    const withChange = {
      ...base,
      changes: [
        { column: "email", pgCast: "text", newValue: "a", setNull: false },
      ],
    };
    expect(validateInsertRowParams(withChange)).toBe(withChange);
    expect(() =>
      validateInsertRowParams({
        ...base,
        changes: [{ column: "email", pgCast: "text", setNull: "no" }],
      }),
    ).toThrow(/setNull/);
    expect(() =>
      validateInsertRowParams({ ...base, changes: [{ column: 1 }] }),
    ).toThrow(/column/);
  });

  // `pg` binds undefined as NULL, so a dropped value must fail loudly.
  it.each([
    [
      "updateCell",
      (change: object) =>
        validateUpdateCellParams({
          connectionId: "connection",
          schema: "public",
          table: "users",
          pkColumns: ["id"],
          pkValues: [1],
          ...change,
        }),
    ],
    [
      "updateRow",
      (change: object) =>
        validateUpdateRowParams({
          connectionId: "connection",
          schema: "public",
          table: "users",
          pkColumns: ["id"],
          pkValues: [1],
          changes: [change],
        }),
    ],
    [
      "insertRow",
      (change: object) =>
        validateInsertRowParams({
          connectionId: "connection",
          schema: "public",
          table: "users",
          changes: [change],
        }),
    ],
  ])("%s requires newValue unless setNull is true", (_name, validate) => {
    const base = { column: "name", pgCast: "text" };
    expect(() => validate({ ...base, setNull: false })).toThrow(
      /newValue is required/,
    );
    expect(() => validate({ ...base, setNull: true })).not.toThrow();
  });

  it("only opens save dialogs for export and SQL dump grants", () => {
    const options = { purpose: "export", title: "Export" };
    expect(validateSaveDialogOptions(options)).toBe(options);
    expect(() => validateSaveDialogOptions({ purpose: "restore" })).toThrow(
      "saveDialogOptions.purpose is invalid.",
    );
    expect(() => validateSaveDialogOptions({ purpose: "import" })).toThrow(
      "saveDialogOptions.purpose is invalid.",
    );
  });

  it("bounds shell session ids, writes and terminal sizes", () => {
    expect(() =>
      validateShellSessionInput({ sessionId: "../session-1" }),
    ).toThrow(/run identifier/);
    expect(() =>
      validateShellWriteInput({
        sessionId: "session-1",
        data: "x".repeat(1_000_001),
      }),
    ).toThrow(/shellWriteInput.data/);
    expect(() =>
      validateShellResizeInput({
        sessionId: "session-1",
        cols: 1_001,
        rows: 24,
      }),
    ).toThrow(/cols/);
  });

  it("rejects malformed settings patches", () => {
    expect(() =>
      validateSettingsPatch({
        general: { readOnlyMode: "yes" },
      }),
    ).toThrow(/readOnlyMode/);

    expect(() =>
      validateSettingsPatch({
        general: { readOnlyMode: true, unexpected: "persist me" },
      }),
    ).toThrow(/unexpected/);

    expect(
      validateSettingsPatch({ general: { psqlPath: "/usr/bin/psql" } }),
    ).toEqual({ general: { psqlPath: "/usr/bin/psql" } });
    expect(validateSettingsPatch({ general: { psqlPath: "" } })).toEqual({
      general: { psqlPath: "" },
    });
    expect(() => validateSettingsPatch({ general: { psqlPath: 42 } })).toThrow(
      /psqlPath/,
    );
  });

  it("accepts a whole-second query timeout from 0 (no limit) to one day", () => {
    for (const seconds of [0, 30, 86_400]) {
      expect(
        validateSettingsPatch({ general: { queryTimeoutSeconds: seconds } }),
      ).toEqual({ general: { queryTimeoutSeconds: seconds } });
    }
    for (const seconds of [-1, 1.5, 86_401, "30", null, Number.NaN]) {
      expect(() =>
        validateSettingsPatch({ general: { queryTimeoutSeconds: seconds } }),
      ).toThrow(/queryTimeoutSeconds/);
    }
  });

  describe("roles / RBAC", () => {
    it("accepts a snapshot request", () => {
      expect(
        validateRolesSnapshotInput({
          connectionId: "c1",
          targetUser: "reader",
        }),
      ).toEqual({ connectionId: "c1", targetUser: "reader" });
    });

    it("accepts any identifier quoteIdent can carry, up to 63 bytes", () => {
      const unusualNames = ["bad-name!", "Mixed Case", 'quote"d', "ünïcødé"];
      for (const name of unusualNames) {
        expect(
          validateCreateRoleInput({ connectionId: "c1", name, login: true })
            .name,
        ).toBe(name);
      }
      expect(
        validateDropRoleInput({ connectionId: "c1", name: "a".repeat(63) })
          .name,
      ).toHaveLength(63);
    });

    it("rejects empty, NUL-containing, and over-63-byte identifiers", () => {
      expect(() =>
        validateCreateRoleInput({ connectionId: "c1", name: "", login: true }),
      ).toThrow(/non-empty/);
      expect(() =>
        validateCreateRoleInput({
          connectionId: "c1",
          name: "a\u0000b",
          login: true,
        }),
      ).toThrow(/NUL/);
      // 32 two-byte characters = 64 bytes, although only 32 characters.
      expect(() =>
        validateDropRoleInput({ connectionId: "c1", name: "é".repeat(32) }),
      ).toThrow(/63-byte/);
    });

    it("rejects unexpected keys in membership input", () => {
      expect(() =>
        validateMembershipInput({
          connectionId: "c1",
          memberName: "reader",
          parentRoleName: "admins",
          extra: true,
        }),
      ).toThrow(/extra/);
    });

    it("rejects the removed restrictedTables option in db access input", () => {
      const input = {
        connectionId: "c1",
        userName: "reader",
        databaseName: "my-app db",
        level: "readonly",
        applyToFutureTables: true,
      };
      expect(validateSetDbAccessLevelInput(input)).toEqual(input);
      expect(() =>
        validateSetDbAccessLevelInput({ ...input, restrictedTables: ["t"] }),
      ).toThrow(/restrictedTables/);
      expect(() =>
        validateSetDbAccessLevelInput({ ...input, level: "owner" }),
      ).toThrow(/none\/readonly\/readwrite/);
    });

    it("validates per-table restriction entries", () => {
      const input = {
        connectionId: "c1",
        userName: "reader",
        databaseName: "app",
        tables: [
          { schema: "Sales Data", name: "orders-2024", level: "readonly" },
        ],
      };
      expect(validateTableRestrictionInput(input)).toEqual(input);
      expect(() =>
        validateTableRestrictionInput({
          ...input,
          tables: [{ schema: "", name: "orders", level: "readonly" }],
        }),
      ).toThrow(/tables\[0\]\.schema/);
    });

    it("validates trigger toggles", () => {
      const input = {
        connectionId: "c1",
        databaseName: "app",
        schemaName: "public",
        tableName: "orders",
        triggerName: "orders audit",
        enabled: false,
      };
      expect(validateSetTriggerEnabledInput(input)).toEqual(input);
      expect(() =>
        validateSetTriggerEnabledInput({ ...input, enabled: "no" }),
      ).toThrow(/enabled/);
    });

    it("rejects unknown keys in drop-role payloads", () => {
      expect(() =>
        validateDropRoleInput({
          connectionId: "c1",
          name: "reader",
          force: true,
        }),
      ).toThrow(/force/);
    });
  });

  describe("backup / restore", () => {
    const target = { connectionId: "c1", database: "app" };

    it("accepts a restore with production confirmation", () => {
      const input = {
        runId: "run-12345678",
        target,
        backupPath: "/tmp/app.dump",
        backupTarget: true,
        confirmProduction: true,
      };
      expect(validateBackupRestoreInput(input)).toEqual(input);
    });

    it("rejects a non-boolean production confirmation and unknown keys", () => {
      const input = { runId: "run-12345678", target, backupPath: "/a.dump" };
      expect(() =>
        validateBackupRestoreInput({ ...input, confirmProduction: "yes" }),
      ).toThrow(/confirmProduction/);
      expect(() =>
        validateBackupRestoreInput({ ...input, mode: "row-sync" }),
      ).toThrow(/mode/);
    });

    it("validates run identifiers and endpoint database names", () => {
      expect(() => validateBackupCancelInput({ runId: "short" })).toThrow(
        /run identifier/,
      );
      expect(
        validateBackupCreateInput({
          runId: "run-12345678",
          source: { connectionId: "c1", database: "host=evil dbname=x" },
        }).source.database,
      ).toBe("host=evil dbname=x");
      expect(() =>
        validateBackupCreateInput({
          runId: "run-12345678",
          source: { connectionId: "c1", database: "" },
        }),
      ).toThrow(/database/);
    });

    it("rejects oversized payloads", () => {
      expect(() =>
        validateBackupRestoreInput({
          runId: "run-12345678",
          target,
          backupPath: "x".repeat(3_000_000),
        }),
      ).toThrow(/payload limit/);
    });
  });
});
