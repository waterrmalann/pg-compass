import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TableDataChannels } from "@/shared/constants/ipc-channels";

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  showSaveDialog: vi.fn(),
  showOpenDialog: vi.fn(),
  getRows: vi.fn(),
  getQueryColumns: vi.fn(),
  getJsonKeys: vi.fn(),
  executeQuery: vi.fn(),
  cancelQuery: vi.fn(),
  getStructure: vi.fn(),
  getIndexes: vi.fn(),
  getConstraints: vi.fn(),
  getTriggers: vi.fn(),
  getTypes: vi.fn(),
  toggleTrigger: vi.fn(),
  exportData: vi.fn(),
  previewQuerySql: vi.fn(),
  sqlDump: vi.fn(),
  importData: vi.fn(),
  insertRow: vi.fn(),
  updateCell: vi.fn(),
  updateRow: vi.fn(),
  deleteRow: vi.fn(),
  deleteRows: vi.fn(),
  searchForeignKey: vi.fn(),
}));

vi.mock("electron", () => ({
  ipcMain: { handle: mocks.handle },
  dialog: {
    showSaveDialog: mocks.showSaveDialog,
    showOpenDialog: mocks.showOpenDialog,
  },
  BrowserWindow: { fromWebContents: () => null },
}));

vi.mock("@/main/table-data-rows", () => ({
  getRows: mocks.getRows,
  getQueryColumns: mocks.getQueryColumns,
  getJsonKeys: mocks.getJsonKeys,
  executeQuery: mocks.executeQuery,
  cancelQuery: mocks.cancelQuery,
}));

vi.mock("@/main/table-data-meta", () => ({
  getStructure: mocks.getStructure,
  getIndexes: mocks.getIndexes,
  getConstraints: mocks.getConstraints,
  getTriggers: mocks.getTriggers,
  getTypes: mocks.getTypes,
  toggleTrigger: mocks.toggleTrigger,
}));

vi.mock("@/main/table-data-export", () => ({
  exportData: mocks.exportData,
  previewQuerySql: mocks.previewQuerySql,
  sqlDump: mocks.sqlDump,
}));

vi.mock("@/main/table-data-import", () => ({
  importData: mocks.importData,
}));

vi.mock("@/main/table-data-write", () => ({
  insertRow: mocks.insertRow,
  updateCell: mocks.updateCell,
  updateRow: mocks.updateRow,
  deleteRow: mocks.deleteRow,
  deleteRows: mocks.deleteRows,
}));

vi.mock("@/main/table-data-fk", () => ({
  searchForeignKey: mocks.searchForeignKey,
}));

import { approveSavePath, configureIpcSecurity } from "@/main/ipc-security";
import { QueryDslFailure } from "@/main/query-dsl/prepare";
import { registerTableDataHandlers } from "@/main/table-data-ipc";

const RENDERER_URL = "file:///app/index.html";
const TABLE = { connectionId: "conn-1", schema: "app", table: "users" };
const NO_QUERY = { filter: "", projection: "", sort: "", skip: "", limit: "" };
const ROW_IDENTITY = { ...TABLE, pkColumns: ["id"], pkValues: [1] };
const TEXT_CHANGE = {
  column: "display_name",
  pgCast: "text",
  newValue: "Ada",
  setNull: false,
};

function createEvent(url = RENDERER_URL, senderId = 1) {
  const mainFrame = { url };
  return {
    senderFrame: mainFrame,
    sender: { id: senderId, mainFrame, once: vi.fn(), send: vi.fn() },
  };
}

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

function getHandler(channel: string): Handler {
  const call = mocks.handle.mock.calls.find(([name]) => name === channel);
  if (!call) throw new Error(`No handler registered for ${channel}`);
  return call[1] as Handler;
}

/**
 * Channels whose handler validates a payload and forwards it unchanged to a
 * single module function. File-backed channels are covered separately
 * because they also need an approved path.
 */
const FORWARDING_CASES = [
  {
    channel: TableDataChannels.GET_ROWS,
    target: mocks.getRows,
    payload: { ...TABLE, page: 1, pageSize: 50, query: NO_QUERY },
    invalid: { ...TABLE, page: 0, pageSize: 50, query: NO_QUERY },
  },
  {
    channel: TableDataChannels.GET_QUERY_COLUMNS,
    target: mocks.getQueryColumns,
    payload: TABLE,
    invalid: { ...TABLE, table: "" },
  },
  {
    channel: TableDataChannels.GET_JSON_KEYS,
    target: mocks.getJsonKeys,
    payload: {
      ...TABLE,
      column: "profile",
      path: [{ kind: "key", value: "a" }],
    },
    invalid: { ...TABLE, column: "profile", path: [{ kind: "nope" }] },
  },
  {
    channel: TableDataChannels.GET_STRUCTURE,
    target: mocks.getStructure,
    payload: TABLE,
    invalid: { ...TABLE, extra: true },
  },
  {
    channel: TableDataChannels.GET_INDEXES,
    target: mocks.getIndexes,
    payload: TABLE,
    invalid: { ...TABLE, schema: 42 },
  },
  {
    channel: TableDataChannels.GET_CONSTRAINTS,
    target: mocks.getConstraints,
    payload: TABLE,
    invalid: null,
  },
  {
    channel: TableDataChannels.GET_TRIGGERS,
    target: mocks.getTriggers,
    payload: TABLE,
    invalid: [],
  },
  {
    channel: TableDataChannels.GET_TYPES,
    target: mocks.getTypes,
    payload: TABLE,
    invalid: "app.users",
  },
  {
    channel: TableDataChannels.TOGGLE_TRIGGER,
    target: mocks.toggleTrigger,
    payload: { ...TABLE, trigger: "audit", enabled: false },
    invalid: { ...TABLE, trigger: "audit", enabled: "off" },
  },
  {
    channel: TableDataChannels.EXECUTE_QUERY,
    target: mocks.executeQuery,
    payload: {
      connectionId: "conn-1",
      queryId: "q-1",
      sql: "SELECT 1",
      page: 1,
      pageSize: 100,
    },
    invalid: {
      connectionId: "conn-1",
      queryId: "q-1",
      sql: "SELECT 1",
      page: 1,
      pageSize: 101,
    },
  },
  {
    channel: TableDataChannels.PREVIEW_QUERY_SQL,
    target: mocks.previewQuerySql,
    payload: { ...TABLE, query: NO_QUERY },
    invalid: { ...TABLE, query: { ...NO_QUERY, filter: 1 } },
  },
  {
    channel: TableDataChannels.INSERT_ROW,
    target: mocks.insertRow,
    payload: { ...TABLE, changes: [TEXT_CHANGE] },
    invalid: {
      ...TABLE,
      changes: [{ ...TEXT_CHANGE, newValue: undefined }],
    },
  },
  {
    channel: TableDataChannels.UPDATE_CELL,
    target: mocks.updateCell,
    payload: { ...ROW_IDENTITY, ...TEXT_CHANGE },
    invalid: { ...ROW_IDENTITY, ...TEXT_CHANGE, pkValues: [] },
  },
  {
    channel: TableDataChannels.UPDATE_ROW,
    target: mocks.updateRow,
    payload: { ...ROW_IDENTITY, changes: [TEXT_CHANGE] },
    invalid: { ...ROW_IDENTITY, changes: [] },
  },
  {
    channel: TableDataChannels.DELETE_ROWS,
    target: mocks.deleteRows,
    payload: { ...TABLE, filter: "{ id: 1 }" },
    invalid: { ...TABLE, filter: null },
  },
  {
    channel: TableDataChannels.SEARCH_FK,
    target: mocks.searchForeignKey,
    payload: {
      ...TABLE,
      valueColumn: "id",
      labelColumn: "email",
      query: "user",
      limit: 20,
    },
    invalid: {
      ...TABLE,
      valueColumn: "id",
      labelColumn: "email",
      query: "user",
      limit: 1_000,
    },
  },
];

describe("table data IPC handlers", () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    configureIpcSecurity(RENDERER_URL);
    registerTableDataHandlers();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("registers a handler for every invokable table data channel", () => {
    const pushChannels = new Set<string>([
      TableDataChannels.EXPORT_PROGRESS,
      TableDataChannels.IMPORT_PROGRESS,
    ]);
    const expected = Object.values(TableDataChannels)
      .filter((channel) => !pushChannels.has(channel))
      .sort();
    const registered = mocks.handle.mock.calls
      .map(([name]) => name as string)
      .sort();
    expect(registered).toEqual(expected);
  });

  it("rejects every channel from an untrusted renderer", () => {
    const untrusted = createEvent("https://evil.example/");
    for (const [channel] of mocks.handle.mock.calls as [string][]) {
      expect(() => getHandler(channel)(untrusted, TABLE)).toThrow(
        /untrusted renderer/,
      );
    }
    for (const { target } of FORWARDING_CASES) {
      expect(target).not.toHaveBeenCalled();
    }
  });

  it.each(FORWARDING_CASES)(
    "$channel forwards a valid payload",
    async ({ channel, target, payload }) => {
      target.mockResolvedValue("result");
      const result = await getHandler(channel)(createEvent(), payload);
      expect(result).toEqual({ success: true, data: "result" });
      expect(target).toHaveBeenCalledWith(payload);
    },
  );

  it.each(FORWARDING_CASES)(
    "$channel rejects an invalid payload without forwarding",
    async ({ channel, target, invalid }) => {
      const result = (await getHandler(channel)(createEvent(), invalid)) as {
        success: boolean;
        error: string;
      };
      expect(result.success).toBe(false);
      expect(result.error).toEqual(expect.any(String));
      expect(target).not.toHaveBeenCalled();
    },
  );

  it("forwards cancel requests by connection and query id", async () => {
    mocks.cancelQuery.mockResolvedValue("cancel-requested");
    const result = await getHandler(TableDataChannels.CANCEL_QUERY)(
      createEvent(),
      { connectionId: "conn-1", queryId: "q-1" },
    );
    expect(result).toEqual({
      success: true,
      data: { status: "cancel-requested" },
    });
    expect(mocks.cancelQuery).toHaveBeenCalledWith("conn-1", "q-1");
  });

  it("reports deleteRow success without returning data", async () => {
    mocks.deleteRow.mockResolvedValue(undefined);
    const result = await getHandler(TableDataChannels.DELETE_ROW)(
      createEvent(),
      ROW_IDENTITY,
    );
    expect(result).toEqual({ success: true, data: undefined });
    expect(mocks.deleteRow).toHaveBeenCalledWith(ROW_IDENTITY);
  });

  it("returns a structured query DSL failure for Data-tab reads", async () => {
    const errors = [
      {
        field: "filter",
        message: "Unknown column nope.",
        from: 2,
        to: 6,
      },
    ];
    mocks.getRows.mockRejectedValue(new QueryDslFailure(errors as never));
    const result = await getHandler(TableDataChannels.GET_ROWS)(createEvent(), {
      ...TABLE,
      page: 1,
      pageSize: 50,
      query: NO_QUERY,
    });
    expect(result).toEqual({
      success: false,
      error: "Unknown column nope.",
      failure: { kind: "query-dsl", errors },
    });
  });

  it("returns a database failure for other Data-tab errors", async () => {
    mocks.deleteRows.mockRejectedValue(new Error("permission denied"));
    const result = await getHandler(TableDataChannels.DELETE_ROWS)(
      createEvent(),
      { ...TABLE, filter: "" },
    );
    expect(result).toEqual({
      success: false,
      error: "permission denied",
      failure: { kind: "database", message: "permission denied" },
    });
  });

  it("returns a plain error for write failures such as read-only mode", async () => {
    mocks.updateRow.mockRejectedValue(new Error("Read-only mode is on."));
    const result = await getHandler(TableDataChannels.UPDATE_ROW)(
      createEvent(),
      { ...ROW_IDENTITY, changes: [TEXT_CHANGE] },
    );
    expect(result).toEqual({ success: false, error: "Read-only mode is on." });
  });

  describe("file dialogs and approved paths", () => {
    const exportPath = path.resolve("exports", "users.csv");

    it("rejects a save dialog with an unknown purpose", async () => {
      const result = (await getHandler(TableDataChannels.SHOW_SAVE_DIALOG)(
        createEvent(),
        { purpose: "restore" },
      )) as { success: boolean };
      expect(result.success).toBe(false);
      expect(mocks.showSaveDialog).not.toHaveBeenCalled();
    });

    it("returns null when the save dialog is cancelled", async () => {
      vi.stubEnv("PG_COMPASS_TEST_SAVE_DIALOG_PATH", "");
      vi.stubEnv("PG_COMPASS_TEST_SAVE_DIALOG_DIR", "");
      mocks.showSaveDialog.mockResolvedValue({ canceled: true });
      const result = await getHandler(TableDataChannels.SHOW_SAVE_DIALOG)(
        createEvent(),
        { purpose: "export", defaultPath: "users.csv" },
      );
      expect(result).toEqual({ success: true, data: null });
      expect(mocks.showSaveDialog).toHaveBeenCalledWith({
        defaultPath: "users.csv",
      });
    });

    it("exports only to a path the save dialog approved, once", async () => {
      vi.stubEnv("PG_COMPASS_TEST_SAVE_DIALOG_PATH", "");
      vi.stubEnv("PG_COMPASS_TEST_SAVE_DIALOG_DIR", "");
      mocks.showSaveDialog.mockResolvedValue({
        canceled: false,
        filePath: exportPath,
      });
      mocks.exportData.mockResolvedValue({ rowCount: 3 });
      const event = createEvent();

      const dialogResult = await getHandler(TableDataChannels.SHOW_SAVE_DIALOG)(
        event,
        { purpose: "export" },
      );
      expect(dialogResult).toEqual({ success: true, data: exportPath });

      const params = { ...TABLE, format: "csv", filePath: exportPath };
      const first = await getHandler(TableDataChannels.EXPORT_DATA)(
        event,
        params,
      );
      expect(first).toEqual({ success: true, data: { rowCount: 3 } });
      expect(mocks.exportData).toHaveBeenCalledWith(params, event.sender);

      const replay = (await getHandler(TableDataChannels.EXPORT_DATA)(
        event,
        params,
      )) as { success: boolean; error: string };
      expect(replay.success).toBe(false);
      expect(replay.error).toMatch(/not approved/);
      expect(mocks.exportData).toHaveBeenCalledTimes(1);
    });

    it("refuses an export grant for a SQL dump", async () => {
      const event = createEvent();
      approveSavePath(event as never, exportPath, "export");
      const result = (await getHandler(TableDataChannels.SQL_DUMP)(event, {
        ...TABLE,
        filePath: exportPath,
      })) as { success: boolean; error: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/not approved/);
      expect(mocks.sqlDump).not.toHaveBeenCalled();
    });

    it("dumps to an approved sql-dump path", async () => {
      const event = createEvent();
      const dumpPath = approveSavePath(event as never, "dump.sql", "sql-dump");
      mocks.sqlDump.mockResolvedValue({ rowCount: 1 });
      const result = await getHandler(TableDataChannels.SQL_DUMP)(event, {
        ...TABLE,
        filePath: dumpPath,
      });
      expect(result).toEqual({ success: true, data: { rowCount: 1 } });
      expect(mocks.sqlDump).toHaveBeenCalledWith(
        { ...TABLE, filePath: dumpPath },
        event.sender,
      );
    });

    it("imports only from the file chosen in the open dialog", async () => {
      const importPath = path.resolve("imports", "users.csv");
      vi.stubEnv("PG_COMPASS_TEST_OPEN_DIALOG_PATH", "");
      mocks.showOpenDialog.mockResolvedValue({
        canceled: false,
        filePaths: [importPath],
      });
      mocks.importData.mockResolvedValue({ insertedCount: 2 });
      const event = createEvent();
      const params = {
        ...TABLE,
        filePath: importPath,
        format: "csv",
        operationId: "op-1",
      };

      const otherSender = createEvent(RENDERER_URL, 2);
      await getHandler(TableDataChannels.SHOW_OPEN_DIALOG)(otherSender, {
        purpose: "import",
      });
      const wrongSender = (await getHandler(TableDataChannels.IMPORT_DATA)(
        event,
        params,
      )) as { success: boolean };
      expect(wrongSender.success).toBe(false);

      await getHandler(TableDataChannels.SHOW_OPEN_DIALOG)(event, {
        purpose: "import",
      });
      const result = await getHandler(TableDataChannels.IMPORT_DATA)(
        event,
        params,
      );
      expect(result).toEqual({ success: true, data: { insertedCount: 2 } });
      expect(mocks.importData).toHaveBeenCalledTimes(1);
      expect(mocks.importData).toHaveBeenCalledWith(params, event.sender);
    });

    it("rejects an open dialog for anything but import", async () => {
      const result = (await getHandler(TableDataChannels.SHOW_OPEN_DIALOG)(
        createEvent(),
        { purpose: "export" },
      )) as { success: boolean };
      expect(result.success).toBe(false);
      expect(mocks.showOpenDialog).not.toHaveBeenCalled();
    });
  });
});
