import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionChannels } from "@/shared/constants/ipc-channels";
import type { ConnectionConfig } from "@/shared/types/connection";

interface FakeClient {
  query: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
}

const { LOCAL_CONNECTION } = vi.hoisted(() => ({
  LOCAL_CONNECTION: {
    id: "local",
    label: "Local",
    favourite: false,
    mode: "fields",
    fields: {
      host: "localhost",
      port: 5432,
      database: "postgres",
      user: "postgres",
      password: "secret",
    },
  } satisfies ConnectionConfig,
}));

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  showOpenDialog: vi.fn(),
  clients: [] as FakeClient[],
  queryError: null as Error | null,
  getAllConnections: vi.fn(),
  createConnection: vi.fn(),
  updateConnection: vi.fn(),
  deleteConnection: vi.fn(),
  toggleFavourite: vi.fn(),
  destroyPool: vi.fn(),
  withPoolClient: vi.fn(),
  getSchemaDiagram: vi.fn(),
}));

vi.mock("electron", () => ({
  ipcMain: { handle: mocks.handle },
  dialog: { showOpenDialog: mocks.showOpenDialog },
  BrowserWindow: { fromWebContents: () => null },
}));

vi.mock("pg", () => {
  class Client {
    connect = vi.fn(async () => undefined);
    query = vi.fn(async () => {
      if (mocks.queryError) throw mocks.queryError;
      return { rows: [{ "?column?": 1 }] };
    });
    end = vi.fn(async () => undefined);
    on = vi.fn();
    constructor() {
      mocks.clients.push(this);
    }
  }
  class Pool {}
  return { Client, Pool };
});

vi.mock("@/main/connection-store", () => ({
  getAllConnections: mocks.getAllConnections,
  getConnectionById: (id: string) =>
    id === "local" ? LOCAL_CONNECTION : undefined,
  createConnection: mocks.createConnection,
  updateConnection: mocks.updateConnection,
  deleteConnection: mocks.deleteConnection,
  toggleFavourite: mocks.toggleFavourite,
}));

vi.mock("@/main/pg-utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/main/pg-utils")>()),
  destroyPool: mocks.destroyPool,
  withPoolClient: mocks.withPoolClient,
}));

vi.mock("@/main/schema-diagram", () => ({
  getSchemaDiagram: mocks.getSchemaDiagram,
}));

import { configureIpcSecurity } from "@/main/ipc-security";
import { registerConnectionHandlers } from "@/main/connection-ipc";

const RENDERER_URL = "file:///app/index.html";
const mainFrame = { url: RENDERER_URL };
const event = { senderFrame: mainFrame, sender: { id: 1, mainFrame } };

const FIELDS_INPUT = {
  label: "Local",
  favourite: false,
  mode: "fields",
  fields: {
    host: "localhost",
    port: 5432,
    database: "postgres",
    user: "postgres",
    password: "secret",
  },
};

function getHandler(channel: string) {
  const call = mocks.handle.mock.calls.find(([name]) => name === channel);
  if (!call) throw new Error(`No handler registered for ${channel}`);
  return call[1] as (event: unknown, ...args: unknown[]) => Promise<unknown>;
}

function resetMocks() {
  for (const mock of Object.values(mocks)) {
    if (typeof mock === "function") mock.mockReset();
  }
  mocks.clients.length = 0;
  mocks.queryError = null;
}

describe("connection test handler", () => {
  beforeEach(() => {
    resetMocks();
    configureIpcSecurity(RENDERER_URL);
    registerConnectionHandlers();
  });

  it("reports success and closes the probe connection", async () => {
    const result = await getHandler(ConnectionChannels.TEST)(event, "local");
    expect(result).toEqual({ success: true, data: true });
    expect(mocks.clients).toHaveLength(1);
    expect(mocks.clients[0]!.end).toHaveBeenCalledOnce();
  });

  it("closes the probe connection when the test query fails", async () => {
    mocks.queryError = new Error("canceling statement due to timeout");
    const result = await getHandler(ConnectionChannels.TEST)(event, "local");
    expect(result).toEqual({
      success: false,
      error: "canceling statement due to timeout",
    });
    expect(mocks.clients[0]!.end).toHaveBeenCalledOnce();
  });

  it("reports an unknown connection without connecting", async () => {
    const result = await getHandler(ConnectionChannels.TEST)(event, "missing");
    expect(result).toEqual({
      success: false,
      error: "Connection not found.",
    });
    expect(mocks.clients).toHaveLength(0);
  });
});

describe("connection handler registration and validation", () => {
  beforeEach(() => {
    resetMocks();
    configureIpcSecurity(RENDERER_URL);
    registerConnectionHandlers();
  });

  it("registers every connection channel", () => {
    const registered = mocks.handle.mock.calls
      .map(([name]) => name as string)
      .sort();
    expect(registered).toEqual(Object.values(ConnectionChannels).sort());
  });

  it("rejects every channel from an untrusted renderer", () => {
    const untrustedFrame = { url: "https://evil.example/" };
    const untrusted = {
      senderFrame: untrustedFrame,
      sender: { id: 1, mainFrame: untrustedFrame },
    };
    for (const channel of Object.values(ConnectionChannels)) {
      expect(() => getHandler(channel)(untrusted, "local")).toThrow(
        /untrusted renderer/,
      );
    }
    expect(mocks.getAllConnections).not.toHaveBeenCalled();
    expect(mocks.deleteConnection).not.toHaveBeenCalled();
  });

  it("lists connections from the store", async () => {
    mocks.getAllConnections.mockReturnValue([LOCAL_CONNECTION]);
    const result = await getHandler(ConnectionChannels.GET_ALL)(event);
    expect(result).toEqual({ success: true, data: [LOCAL_CONNECTION] });
  });

  it("gets a connection by id and reports a missing one", async () => {
    const getById = getHandler(ConnectionChannels.GET_BY_ID);
    expect(await getById(event, "local")).toEqual({
      success: true,
      data: LOCAL_CONNECTION,
    });
    expect(await getById(event, "missing")).toEqual({
      success: false,
      error: "Connection not found.",
    });
    expect(await getById(event, 42)).toMatchObject({ success: false });
  });

  it("creates a connection from a valid input", async () => {
    mocks.createConnection.mockReturnValue(LOCAL_CONNECTION);
    const result = await getHandler(ConnectionChannels.CREATE)(
      event,
      FIELDS_INPUT,
    );
    expect(result).toEqual({ success: true, data: LOCAL_CONNECTION });
    expect(mocks.createConnection).toHaveBeenCalledWith(FIELDS_INPUT);
  });

  it.each([
    ["a non-object input", "postgres://localhost"],
    ["an unknown mode", { ...FIELDS_INPUT, mode: "socket" }],
    [
      "a uri together with fields",
      { ...FIELDS_INPUT, uri: "postgres://localhost" },
    ],
    [
      "an out-of-range port",
      { ...FIELDS_INPUT, fields: { ...FIELDS_INPUT.fields, port: 70_000 } },
    ],
    ["an unknown key", { ...FIELDS_INPUT, sslmode: "disable" }],
  ])("refuses to create from %s", async (_label, input) => {
    const result = (await getHandler(ConnectionChannels.CREATE)(
      event,
      input,
    )) as { success: boolean; error: string };
    expect(result.success).toBe(false);
    expect(result.error).toEqual(expect.any(String));
    expect(mocks.createConnection).not.toHaveBeenCalled();
  });

  it("saves an update before closing the old pool and tunnel", async () => {
    const order: string[] = [];
    mocks.destroyPool.mockImplementation(async () => {
      order.push("destroyPool");
    });
    mocks.updateConnection.mockImplementation(() => {
      order.push("updateConnection");
      return LOCAL_CONNECTION;
    });
    const result = await getHandler(ConnectionChannels.UPDATE)(
      event,
      "local",
      FIELDS_INPUT,
    );
    expect(result).toEqual({ success: true, data: LOCAL_CONNECTION });
    expect(mocks.destroyPool).toHaveBeenCalledWith("local");
    expect(mocks.updateConnection).toHaveBeenCalledWith("local", FIELDS_INPUT);
    // A request landing while the pool closes rebuilds from the new settings.
    expect(order).toEqual(["updateConnection", "destroyPool"]);
  });

  it("does not touch the pool when an update input is invalid", async () => {
    const result = (await getHandler(ConnectionChannels.UPDATE)(
      event,
      "local",
      { ...FIELDS_INPUT, favourite: "yes" },
    )) as { success: boolean };
    expect(result.success).toBe(false);
    expect(mocks.destroyPool).not.toHaveBeenCalled();
    expect(mocks.updateConnection).not.toHaveBeenCalled();
  });

  it("reports an update of a missing connection", async () => {
    mocks.updateConnection.mockReturnValue(undefined);
    const result = await getHandler(ConnectionChannels.UPDATE)(
      event,
      "missing",
      FIELDS_INPUT,
    );
    expect(result).toEqual({
      success: false,
      error: "Connection not found.",
    });
  });

  it("closes the pool and deletes a connection", async () => {
    mocks.deleteConnection.mockReturnValue(true);
    const deleteHandler = getHandler(ConnectionChannels.DELETE);
    expect(await deleteHandler(event, "local")).toEqual({
      success: true,
      data: true,
    });
    expect(mocks.destroyPool).toHaveBeenCalledWith("local");

    mocks.deleteConnection.mockReturnValue(false);
    expect(await deleteHandler(event, "missing")).toEqual({
      success: false,
      error: "Connection not found.",
    });
    expect(await deleteHandler(event, "")).toMatchObject({ success: false });
  });

  it("toggles a favourite", async () => {
    const favourite = { ...LOCAL_CONNECTION, favourite: true };
    mocks.toggleFavourite.mockReturnValue(favourite);
    const result = await getHandler(ConnectionChannels.TOGGLE_FAVOURITE)(
      event,
      "local",
    );
    expect(result).toEqual({ success: true, data: favourite });
    expect(mocks.toggleFavourite).toHaveBeenCalledWith("local");
  });

  it("loads the schema tree through the pool with validated options", async () => {
    mocks.withPoolClient.mockResolvedValue([]);
    const getTree = getHandler(ConnectionChannels.GET_SCHEMA_TREE);
    expect(
      await getTree(event, "local", { includeInternalSchemas: true }),
    ).toEqual({ success: true, data: [] });
    expect(mocks.withPoolClient).toHaveBeenCalledWith(
      "local",
      expect.any(Function),
    );

    const invalid = (await getTree(event, "local", {
      includeInternalSchemas: "yes",
    })) as { success: boolean };
    expect(invalid.success).toBe(false);
    expect(mocks.withPoolClient).toHaveBeenCalledTimes(1);
  });

  it("forwards schema diagram requests and rejects bad schema lists", async () => {
    mocks.getSchemaDiagram.mockResolvedValue({ tables: [] });
    const getDiagram = getHandler(ConnectionChannels.GET_SCHEMA_DIAGRAM);
    const params = { connectionId: "local", schemas: ["app"] };
    expect(await getDiagram(event, params)).toEqual({
      success: true,
      data: { tables: [] },
    });
    expect(mocks.getSchemaDiagram).toHaveBeenCalledWith(params);

    const invalid = (await getDiagram(event, {
      connectionId: "local",
      schemas: "app",
    })) as { success: boolean };
    expect(invalid.success).toBe(false);
    expect(mocks.getSchemaDiagram).toHaveBeenCalledTimes(1);
  });

  it("opens a file dialog for connection certificate files", async () => {
    const openFile = getHandler(ConnectionChannels.SHOW_OPEN_FILE_DIALOG);
    mocks.showOpenDialog.mockResolvedValue({
      canceled: false,
      filePaths: ["/certs/root.crt"],
    });
    const options = {
      title: "Choose CA certificate",
      filters: [{ name: "Certificates", extensions: ["crt", "pem"] }],
    };
    expect(await openFile(event, options)).toEqual({
      success: true,
      data: "/certs/root.crt",
    });
    expect(mocks.showOpenDialog).toHaveBeenCalledWith({
      title: "Choose CA certificate",
      defaultPath: undefined,
      filters: options.filters,
      properties: ["openFile"],
    });

    mocks.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
    expect(await openFile(event, options)).toEqual({
      success: true,
      data: null,
    });

    const invalid = (await openFile(event, {
      title: "x",
      properties: ["openDirectory"],
    })) as { success: boolean };
    expect(invalid.success).toBe(false);
    expect(mocks.showOpenDialog).toHaveBeenCalledTimes(2);
  });
});
