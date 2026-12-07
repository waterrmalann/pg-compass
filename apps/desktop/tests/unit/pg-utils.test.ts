import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventEmitter } from "node:events";
import fs from "node:fs";
import net from "node:net";
import type tls from "node:tls";
import os from "node:os";
import path from "node:path";
import type { ConnectionConfig } from "@/shared/types/connection";

// Track Pool instances the code creates so we can assert lifecycle.
interface FakePool extends EventEmitter {
  config: Record<string, unknown>;
  ended: boolean;
  endImpl: () => Promise<void>;
  connect: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
}
const poolsCreated: FakePool[] = [];
interface FakeClient extends EventEmitter {
  config: Record<string, unknown>;
  end: ReturnType<typeof vi.fn>;
}
const clientsCreated: FakeClient[] = [];

vi.mock("pg", async () => {
  const { EventEmitter } = await import("node:events");
  class Pool extends EventEmitter {
    config: Record<string, unknown>;
    ended = false;
    endImpl: () => Promise<void> = async () => {
      this.ended = true;
    };
    connect = vi.fn(async () =>
      Object.assign(new EventEmitter(), { release: vi.fn() }),
    );
    end = vi.fn(() => this.endImpl());
    constructor(config: Record<string, unknown>) {
      super();
      this.config = config;
      poolsCreated.push(this as unknown as FakePool);
    }
  }
  class Client extends EventEmitter {
    config: Record<string, unknown>;
    connect = vi.fn(async () => undefined);
    end = vi.fn(async () => undefined);
    constructor(config: Record<string, unknown>) {
      super();
      this.config = config;
      clientsCreated.push(this as unknown as FakeClient);
    }
  }
  return { Pool, Client };
});

vi.mock("@/main/connection-store", () => ({
  getConnectionById: vi.fn(),
}));

vi.mock("@/main/ssh-tunnel", () => ({
  ensureTunnel: vi.fn(async () => undefined),
  closeTunnel: vi.fn(async () => undefined),
  closeAllTunnels: vi.fn(async () => undefined),
}));

async function loadUtils() {
  vi.resetModules();
  poolsCreated.length = 0;
  clientsCreated.length = 0;
  return {
    utils: await import("@/main/pg-utils"),
    store: await import("@/main/connection-store"),
  };
}

const fieldsConnection: ConnectionConfig = {
  id: "conn-1",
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

function createTempFile(contents: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pg-compass-ssl-"));
  const filePath = path.join(dir, "cert.pem");
  fs.writeFileSync(filePath, contents, "utf8");
  return filePath;
}

describe("buildPgConfig", () => {
  it("uses connectionString when mode is uri", async () => {
    const { utils } = await loadUtils();
    const config = utils.buildPgConfig({
      id: "c",
      label: "x",
      favourite: false,
      mode: "uri",
      uri: "postgres://u:p@h/db",
    });
    expect(config).toEqual({ connectionString: "postgres://u:p@h/db" });
  });

  it("throws when mode is fields but fields are missing", async () => {
    const { utils } = await loadUtils();
    expect(() =>
      utils.buildPgConfig({
        id: "c",
        label: "x",
        favourite: false,
        mode: "fields",
      } as unknown as ConnectionConfig),
    ).toThrow(/fields/i);
  });

  it("maps field config with SSL options and omits unset SSL fields", async () => {
    const { utils } = await loadUtils();
    const caPath = createTempFile("CA");
    const config = utils.buildPgConfig({
      ...fieldsConnection,
      ssl: { enabled: true, rejectUnauthorized: false, ca: caPath },
    });
    expect(config).toMatchObject({
      host: "localhost",
      port: 5432,
      ssl: { rejectUnauthorized: false, ca: "CA" },
    });
    expect((config as { ssl: Record<string, unknown> }).ssl).not.toHaveProperty(
      "cert",
    );
  });

  it("adds advanced SSL options to URI connections", async () => {
    const { utils } = await loadUtils();
    const caPath = createTempFile("URI CA");
    const config = utils.buildPgConfig({
      id: "c",
      label: "x",
      favourite: false,
      mode: "uri",
      uri: "postgres://u:p@h/db",
      ssl: { enabled: true, ca: caPath },
    });

    expect(config).toEqual({
      connectionString: "postgres://u:p@h/db",
      ssl: { rejectUnauthorized: true, ca: "URI CA" },
    });
  });

  it("uses pasted PEM contents for inline SSL CA", async () => {
    const { utils } = await loadUtils();
    const pem = [
      "-----BEGIN CERTIFICATE-----",
      "MIIB",
      "-----END CERTIFICATE-----",
    ].join("\n");

    const config = utils.buildPgConfig({
      ...fieldsConnection,
      ssl: { enabled: true, caSource: "inline", ca: `\n${pem}\n` },
    });

    expect(config).toMatchObject({
      ssl: { rejectUnauthorized: true, ca: pem },
    });
  });

  it("decodes base64 PEM contents for inline SSL CA", async () => {
    const { utils } = await loadUtils();
    const pem = [
      "-----BEGIN CERTIFICATE-----",
      "MIIB",
      "-----END CERTIFICATE-----",
    ].join("\n");
    const encoded = Buffer.from(pem, "utf8").toString("base64");

    const config = utils.buildPgConfig({
      ...fieldsConnection,
      ssl: { enabled: true, caSource: "inline", ca: encoded },
    });

    expect(config).toMatchObject({
      ssl: { rejectUnauthorized: true, ca: pem },
    });
  });

  it("throws a clear error when inline SSL CA is invalid", async () => {
    const { utils } = await loadUtils();
    expect(() =>
      utils.buildPgConfig({
        ...fieldsConnection,
        ssl: { enabled: true, caSource: "inline", ca: "not a certificate" },
      }),
    ).toThrow(
      /Inline SSL CA must be PEM text or a base64-encoded PEM certificate/,
    );
  });

  it("throws a clear error when an SSL file path cannot be read", async () => {
    const { utils } = await loadUtils();
    expect(() =>
      utils.buildPgConfig({
        ...fieldsConnection,
        ssl: { enabled: true, ca: "C:/missing/ca.pem" },
      }),
    ).toThrow(/Could not read SSL CA certificate file/);
  });

  it("defaults rejectUnauthorized to true when SSL enabled without override", async () => {
    const { utils } = await loadUtils();
    const config = utils.buildPgConfig({
      ...fieldsConnection,
      ssl: { enabled: true },
    });
    expect(
      (config as { ssl: { rejectUnauthorized: boolean } }).ssl
        .rejectUnauthorized,
    ).toBe(true);
  });
});

const tunnelledConnection: ConnectionConfig = {
  ...fieldsConnection,
  fields: { ...fieldsConnection.fields!, host: "db.internal" },
  ssh: {
    enabled: true,
    host: "bastion",
    port: 22,
    user: "deploy",
    authMethod: "password",
  },
};

describe("SSH tunnel configs", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("never builds a direct config for a tunnelled connection", async () => {
    const { utils } = await loadUtils();
    expect(() => utils.buildPgConfig(tunnelledConnection)).toThrow(
      /SSH tunnel that is not open/,
    );
  });

  it("keeps the database host for TLS but sends the socket to the tunnel", async () => {
    const { utils } = await loadUtils();
    const config = utils.buildPgConfig(tunnelledConnection, {
      tunnelPort: 6543,
    });
    expect(config.host).toBe("db.internal");
    expect(config.port).toBe(5432);

    const connect = vi
      .spyOn(net.Socket.prototype, "connect")
      .mockImplementation(function (this: net.Socket) {
        return this;
      });
    const createStream = config.stream as () => net.Socket;
    const socket = createStream();
    socket.connect(5432, "db.internal");

    expect(connect).toHaveBeenCalledWith(6543, "127.0.0.1");
    socket.destroy();
  });

  it("checks a tunnelled certificate against an IP address database host", async () => {
    const { utils } = await loadUtils();
    const config = utils.buildPgConfig(
      {
        ...tunnelledConnection,
        fields: { ...tunnelledConnection.fields!, host: "10.0.0.5" },
        ssl: { enabled: true, rejectUnauthorized: true },
      },
      { tunnelPort: 6543 },
    );
    const ssl = config.ssl as tls.ConnectionOptions;
    const certificate = {
      subject: { CN: "db" },
      subjectaltname: "IP Address:10.0.0.5",
    } as unknown as tls.PeerCertificate;
    const otherCertificate = {
      subject: { CN: "db" },
      subjectaltname: "IP Address:10.0.0.6",
    } as unknown as tls.PeerCertificate;

    // Node passes the socket's address (the tunnel) as the host name.
    expect(ssl.checkServerIdentity!("127.0.0.1", certificate)).toBeUndefined();
    expect(
      ssl.checkServerIdentity!("127.0.0.1", otherCertificate),
    ).toBeInstanceOf(Error);
    expect(ssl.rejectUnauthorized).toBe(true);
  });

  it("expands a tunnelled URI so its sslmode keeps the identity check", async () => {
    const { utils } = await loadUtils();
    const config = utils.buildPgConfig(
      {
        ...tunnelledConnection,
        mode: "uri",
        fields: undefined,
        uri: "postgresql://app:secret@db.internal:6000/app?sslmode=no-verify",
      },
      { tunnelPort: 6543 },
    );

    expect(config.connectionString).toBeUndefined();
    expect(config.host).toBe("db.internal");
    expect(String(config.port)).toBe("6000");
    expect(config.password).toBe("secret");
    expect(config.ssl).toMatchObject({ rejectUnauthorized: false });
    expect(
      typeof (config.ssl as tls.ConnectionOptions).checkServerIdentity,
    ).toBe("function");
    expect(typeof config.stream).toBe("function");

    const forOtherDatabase = utils.buildPgConfigForDatabase(
      {
        ...tunnelledConnection,
        mode: "uri",
        fields: undefined,
        uri: "postgresql://app:secret@db.internal:6000/app",
      },
      "reports",
      { tunnelPort: 6543 },
    );
    expect(forOtherDatabase.database).toBe("reports");
  });

  it("never caches a pool resolved before the connection was edited", async () => {
    const { utils, store } = await loadUtils();
    const tunnel = await import("@/main/ssh-tunnel");
    let openTunnel: (port: number) => void = () => undefined;
    vi.mocked(tunnel.ensureTunnel)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            openTunnel = resolve;
          }),
      )
      .mockResolvedValueOnce(7000);
    vi.mocked(store.getConnectionById).mockReturnValue(tunnelledConnection);

    const query = utils.withPoolClient("conn-1", async () => undefined);
    await vi.waitFor(() => expect(tunnel.ensureTunnel).toHaveBeenCalled());
    await utils.destroyPool("conn-1");
    openTunnel(6543);
    await query;

    // The stale tunnel port was dropped and the pool built from a fresh one.
    expect(poolsCreated).toHaveLength(1);
    expect(tunnel.ensureTunnel).toHaveBeenCalledTimes(2);
  });

  it("opens the tunnel before creating the pool", async () => {
    const { utils, store } = await loadUtils();
    const tunnel = await import("@/main/ssh-tunnel");
    vi.mocked(tunnel.ensureTunnel).mockResolvedValueOnce(6543);
    vi.mocked(store.getConnectionById).mockReturnValue(tunnelledConnection);

    await utils.withPoolClient("conn-1", async () => undefined);

    expect(tunnel.ensureTunnel).toHaveBeenCalledWith(tunnelledConnection);
    expect(poolsCreated).toHaveLength(1);
    expect(typeof poolsCreated[0]!.config.stream).toBe("function");
  });

  it("closes the tunnel with the pool", async () => {
    const { utils } = await loadUtils();
    const tunnel = await import("@/main/ssh-tunnel");

    await utils.destroyPool("conn-1");
    await utils.destroyAllPools();

    expect(tunnel.closeTunnel).toHaveBeenCalledWith("conn-1");
    expect(tunnel.closeAllTunnels).toHaveBeenCalled();
  });
});

describe("connection safety checks", () => {
  it.each([String.raw`\\evil-host\share\ca.pem`, "//evil-host/share/ca.pem"])(
    "rejects network (UNC) SSL file paths: %s",
    async (uncPath) => {
      const { utils } = await loadUtils();
      expect(() =>
        utils.buildPgConfig({
          ...fieldsConnection,
          ssl: { enabled: true, ca: uncPath },
        }),
      ).toThrow(/not a network \(UNC\) path/);
    },
  );

  it("does not treat local extended-length paths as UNC", async () => {
    const { utils } = await loadUtils();
    expect(() =>
      utils.buildPgConfig({
        ...fieldsConnection,
        ssl: { enabled: true, ca: String.raw`\\?\C:\missing\ca.pem` },
      }),
    ).toThrow(/Could not read SSL CA certificate file/);
  });
});

describe("buildPgConfigForDatabase", () => {
  it("overrides the database for field connections", async () => {
    const { utils } = await loadUtils();
    expect(
      utils.buildPgConfigForDatabase(fieldsConnection, "other db"),
    ).toMatchObject({ host: "localhost", database: "other db" });
  });

  it("encodes the database into URI paths so pg decodes it back exactly", async () => {
    const { utils } = await loadUtils();
    const uriConnection: ConnectionConfig = {
      id: "c",
      label: "x",
      favourite: false,
      mode: "uri",
      uri: "postgres://u:p@h:5432/db?sslmode=disable",
    };
    for (const database of ["my db", "100%", "a/b", "host=evil dbname=x"]) {
      const config = utils.buildPgConfigForDatabase(uriConnection, database);
      const url = new URL(config.connectionString as string);
      // Mirrors pg-connection-string: decodeURI(pathname.slice(1)).
      expect(decodeURI(url.pathname.slice(1))).toBe(database);
      expect(url.hostname).toBe("h");
      expect(url.search).toBe("?sslmode=disable");
    }
  });

  it("refuses URI database names pg could not decode faithfully", async () => {
    const { utils } = await loadUtils();
    expect(() =>
      utils.buildPgConfigForDatabase(
        {
          id: "c",
          label: "x",
          favourite: false,
          mode: "uri",
          uri: "postgres://u:p@h/db",
        },
        "what?#",
      ),
    ).toThrow(/cannot be addressed/);
  });
});

describe("quoteLiteral", () => {
  it("asks the server to quote the value as a bound parameter", async () => {
    const { utils } = await loadUtils();
    const query = vi.fn(async () => ({ rows: [{ quoted: "'it''s'" }] }));
    const quoted = await utils.quoteLiteral({ query } as never, "it's");
    expect(quoted).toBe("'it''s'");
    expect(query).toHaveBeenCalledWith("SELECT quote_literal($1) AS quoted", [
      "it's",
    ]);
  });
});

describe("quoteIdent", () => {
  it("wraps in double quotes and escapes embedded double quotes", async () => {
    const { utils } = await loadUtils();
    expect(utils.quoteIdent("users")).toBe('"users"');
    expect(utils.quoteIdent('we"ird')).toBe('"we""ird"');
    expect(utils.quoteIdent("")).toBe('""');
  });
});

describe("pool lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("creates one pool per connectionId and reuses it across calls", async () => {
    const { utils, store } = await loadUtils();
    (store.getConnectionById as ReturnType<typeof vi.fn>).mockReturnValue(
      fieldsConnection,
    );

    await utils.withPoolClient("conn-1", async () => "ok");
    await utils.withPoolClient("conn-1", async () => "ok");

    expect(poolsCreated).toHaveLength(1);
    expect(poolsCreated[0]!.connect).toHaveBeenCalledTimes(2);
  });

  it("creates distinct pools for distinct connectionIds", async () => {
    const { utils, store } = await loadUtils();
    (store.getConnectionById as ReturnType<typeof vi.fn>).mockImplementation(
      (id: string) => ({ ...fieldsConnection, id }),
    );

    await utils.withPoolClient("conn-1", async () => "ok");
    await utils.withPoolClient("conn-2", async () => "ok");

    expect(poolsCreated).toHaveLength(2);
  });

  it("throws a clear error if the connection cannot be resolved", async () => {
    const { utils, store } = await loadUtils();
    (store.getConnectionById as ReturnType<typeof vi.fn>).mockReturnValue(
      undefined,
    );

    await expect(
      utils.withPoolClient("missing", async () => "ok"),
    ).rejects.toThrow(/not found/i);
  });

  it("releases the client even when the callback throws", async () => {
    const { utils, store } = await loadUtils();
    (store.getConnectionById as ReturnType<typeof vi.fn>).mockReturnValue(
      fieldsConnection,
    );

    await expect(
      utils.withPoolClient("conn-1", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    const connectMock = poolsCreated[0]!.connect;
    const client = await connectMock.mock.results[0]!.value;
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("ends a database client even when the callback throws", async () => {
    const { utils, store } = await loadUtils();
    (store.getConnectionById as ReturnType<typeof vi.fn>).mockReturnValue(
      fieldsConnection,
    );

    await expect(
      utils.withDatabaseClient("conn-1", "other_db", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    expect(clientsCreated).toHaveLength(1);
    expect(clientsCreated[0]!.config).toMatchObject({ database: "other_db" });
    expect(clientsCreated[0]!.end).toHaveBeenCalledOnce();
  });

  it("ends a dedicated client even when the callback throws", async () => {
    const { utils, store } = await loadUtils();
    (store.getConnectionById as ReturnType<typeof vi.fn>).mockReturnValue(
      fieldsConnection,
    );

    await expect(
      utils.withDedicatedClient("conn-1", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    expect(clientsCreated).toHaveLength(1);
    expect(clientsCreated[0]!.end).toHaveBeenCalledOnce();
  });

  it("destroyPool ends the underlying pool and drops it from the map", async () => {
    const { utils, store } = await loadUtils();
    (store.getConnectionById as ReturnType<typeof vi.fn>).mockReturnValue(
      fieldsConnection,
    );

    await utils.withPoolClient("conn-1", async () => "ok");
    await utils.destroyPool("conn-1");

    expect(poolsCreated[0]!.end).toHaveBeenCalledTimes(1);

    // Next call should create a NEW pool (old one was dropped).
    await utils.withPoolClient("conn-1", async () => "ok");
    expect(poolsCreated).toHaveLength(2);
  });

  it("destroyAllPools ends every known pool and clears the map", async () => {
    const { utils, store } = await loadUtils();
    (store.getConnectionById as ReturnType<typeof vi.fn>).mockImplementation(
      (id: string) => ({ ...fieldsConnection, id }),
    );

    await utils.withPoolClient("a", async () => "ok");
    await utils.withPoolClient("b", async () => "ok");
    await utils.destroyAllPools();

    for (const p of poolsCreated) expect(p.end).toHaveBeenCalled();

    // Subsequent withPoolClient should create fresh pools.
    await utils.withPoolClient("a", async () => "ok");
    expect(poolsCreated).toHaveLength(3);
  });

  it("destroyAllPools awaits even when pool.end rejects", async () => {
    const { utils, store } = await loadUtils();
    (store.getConnectionById as ReturnType<typeof vi.fn>).mockReturnValue(
      fieldsConnection,
    );

    await utils.withPoolClient("conn-1", async () => "ok");
    poolsCreated[0]!.endImpl = async () => {
      throw new Error("network");
    };

    await expect(utils.destroyAllPools()).resolves.toBeUndefined();
  });
});

describe("connection error resilience", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  async function loadWithConnection() {
    const loaded = await loadUtils();
    (
      loaded.store.getConnectionById as ReturnType<typeof vi.fn>
    ).mockReturnValue(fieldsConnection);
    return loaded;
  }

  it("listens for pool errors so a dropped idle connection is not uncaught", async () => {
    const { utils } = await loadWithConnection();
    await utils.withPoolClient("conn-1", async () => "ok");

    const pool = poolsCreated[0]!;
    expect(pool.listenerCount("error")).toBe(1);
    const dropped = Object.assign(new Error("terminating connection"), {
      code: "57P01",
      client: { password: "secret" },
    });
    // EventEmitter.emit throws for an unhandled "error"; with a listener it
    // returns true.
    expect(pool.emit("error", dropped)).toBe(true);

    const logged = vi.mocked(console.error).mock.calls.flat().join(" ");
    expect(logged).toContain("terminating connection");
    expect(logged).not.toContain("secret");
  });

  it("catches a connection error emitted while a client is checked out and destroys that client", async () => {
    const { utils } = await loadWithConnection();
    const dropped = new Error("Connection terminated unexpectedly");

    await utils.withPoolClient("conn-1", async (client) => {
      expect(client.emit("error", dropped)).toBe(true);
    });

    const client = await poolsCreated[0]!.connect.mock.results[0]!.value;
    expect(client.release).toHaveBeenCalledWith(dropped);
    expect(client.listenerCount("error")).toBe(0);
  });

  it("releases with the error when the callback fails on a lost connection", async () => {
    const { utils } = await loadWithConnection();
    const terminated = Object.assign(new Error("terminating connection"), {
      code: "57P01",
    });

    await expect(
      utils.withPoolClient("conn-1", async () => {
        throw terminated;
      }),
    ).rejects.toBe(terminated);

    const client = await poolsCreated[0]!.connect.mock.results[0]!.value;
    expect(client.release).toHaveBeenCalledWith(terminated);
  });

  it("returns the client to the pool after an ordinary SQL error", async () => {
    const { utils } = await loadWithConnection();
    const syntaxError = Object.assign(new Error("syntax error"), {
      code: "42601",
    });

    await expect(
      utils.withPoolClient("conn-1", async () => {
        throw syntaxError;
      }),
    ).rejects.toBe(syntaxError);

    const client = await poolsCreated[0]!.connect.mock.results[0]!.value;
    expect(client.release).toHaveBeenCalledWith(undefined);
  });

  it("listens for errors on dedicated and per-database clients", async () => {
    const { utils } = await loadWithConnection();

    await utils.withDedicatedClient("conn-1", async (client) => {
      expect(client.emit("error", new Error("dropped"))).toBe(true);
    });
    await utils.withDatabaseClient("conn-1", "other_db", async (client) => {
      expect(client.emit("error", new Error("dropped"))).toBe(true);
    });

    expect(clientsCreated).toHaveLength(2);
  });

  it.each([
    [Object.assign(new Error("x"), { code: "08006" }), true],
    [Object.assign(new Error("x"), { code: "57P01" }), true],
    [Object.assign(new Error("x"), { code: "ECONNRESET" }), true],
    [Object.assign(new Error("x"), { code: "EPIPE" }), true],
    [Object.assign(new Error("x"), { code: "ETIMEDOUT" }), true],
    [Object.assign(new Error("x"), { code: "ECONNREFUSED" }), true],
    [Object.assign(new Error("x"), { code: "EHOSTUNREACH" }), true],
    [Object.assign(new Error("x"), { code: "ENETUNREACH" }), true],
    [Object.assign(new Error("x"), { code: "ECONNABORTED" }), true],
    // File-system and Node argument errors thrown inside a callback leave
    // the database session healthy.
    [Object.assign(new Error("x"), { code: "ENOENT" }), false],
    [Object.assign(new Error("x"), { code: "EACCES" }), false],
    [Object.assign(new Error("x"), { code: "EEXIST" }), false],
    [Object.assign(new Error("x"), { code: "ERR_INVALID_ARG_TYPE" }), false],
    [
      Object.assign(new Error("x"), { code: "ERR_STREAM_PREMATURE_CLOSE" }),
      false,
    ],
    [new Error("Connection terminated unexpectedly"), true],
    [Object.assign(new Error("x"), { code: "57014" }), false],
    [Object.assign(new Error("x"), { code: "23505" }), false],
    [new Error("Only SELECT statements are allowed."), false],
    ["not an error", false],
  ])("isConnectionLevelError(%o) is %s", async (err, expected) => {
    const { utils } = await loadUtils();
    expect(utils.isConnectionLevelError(err)).toBe(expected);
  });
});
