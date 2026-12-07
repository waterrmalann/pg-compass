import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionConfig, SSHConfig } from "@/shared/types/connection";
import {
  generateClientKey,
  startTestSshServer,
  type TestSshServer,
} from "../support/ssh-server";
import { createTempDir } from "../support/store";

const { showMessageBox } = vi.hoisted(() => ({ showMessageBox: vi.fn() }));

vi.mock("electron", () => ({
  app: { getPath: vi.fn() },
  ipcMain: { on: vi.fn(), handle: vi.fn() },
  BrowserWindow: { getFocusedWindow: () => null },
  dialog: { showMessageBox },
}));

const TRUST = { response: 1 };
const CANCEL = { response: 0 };

/** A TCP server standing in for the database: echoes what it receives. */
async function startEchoServer(): Promise<{
  port: number;
  close: () => Promise<void>;
}> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    socket.pipe(socket);
  });
  const port = await new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve((server.address() as net.AddressInfo).port),
    );
  });
  return {
    port,
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/** Send `message` through the local tunnel port and read the echo. */
function roundTrip(localPort: number, message: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(localPort, "127.0.0.1");
    let received = "";
    socket.on("data", (chunk) => {
      received += chunk.toString("utf8");
      if (received.length >= message.length) {
        socket.end();
        resolve(received);
      }
    });
    socket.on("error", reject);
    socket.on("close", () => {
      if (received.length < message.length) {
        reject(new Error(`tunnel closed after "${received}"`));
      }
    });
    socket.write(message);
  });
}

describe("SSH tunnel", () => {
  let sshServer: TestSshServer;
  let database: Awaited<ReturnType<typeof startEchoServer>>;
  const clientKey = generateClientKey("key-passphrase");

  function connectionThrough(
    ssh: Partial<SSHConfig> = {},
    databasePort = database.port,
  ): ConnectionConfig {
    return {
      id: "tunnelled",
      label: "Tunnelled",
      favourite: false,
      mode: "fields",
      fields: {
        host: "127.0.0.1",
        port: databasePort,
        database: "app",
        user: "app",
        password: "",
      },
      ssh: {
        enabled: true,
        host: "127.0.0.1",
        port: sshServer.port,
        user: "deploy",
        authMethod: "password",
        password: "tunnel-secret",
        ...ssh,
      },
    };
  }

  async function loadTunnel() {
    return import("@/main/ssh-tunnel");
  }

  beforeEach(async () => {
    vi.resetModules();
    showMessageBox.mockReset();
    process.env.PG_COMPASS_STORE_DIR = createTempDir("pg-compass-ssh-store-");
    sshServer = await startTestSshServer({
      username: "deploy",
      password: "tunnel-secret",
      authorizedKey: clientKey.publicKey,
    });
    database = await startEchoServer();
  });

  afterEach(async () => {
    const { closeAllTunnels } = await loadTunnel();
    await closeAllTunnels();
    await sshServer.close();
    await database.close();
    vi.restoreAllMocks();
  });

  it("asks to trust a new host key, then forwards to the database", async () => {
    showMessageBox.mockResolvedValue(TRUST);
    const { ensureTunnel } = await loadTunnel();
    const { fingerprintHostKey } = await import("@/main/ssh-host-keys");

    const localPort = await ensureTunnel(connectionThrough());

    expect(localPort).toEqual(expect.any(Number));
    expect(showMessageBox).toHaveBeenCalledTimes(1);
    const question = showMessageBox.mock
      .calls[0]![0] as Electron.MessageBoxOptions;
    expect(question.message).toBe(
      "Trust the SSH host 127.0.0.1:" + sshServer.port + "?",
    );
    expect(question.detail).toContain(fingerprintHostKey(sshServer.hostKey));
    expect(question.detail).toContain("ssh-ed25519");
    expect(question.cancelId).toBe(0);
    expect(await roundTrip(localPort!, "hello")).toBe("hello");
  });

  it("reuses an open tunnel and remembers a trusted key", async () => {
    showMessageBox.mockResolvedValue(TRUST);
    const { ensureTunnel, closeTunnel } = await loadTunnel();
    const connection = connectionThrough();

    const [first, second] = await Promise.all([
      ensureTunnel(connection),
      ensureTunnel(connection),
    ]);
    expect(second).toBe(first);
    expect(await ensureTunnel(connection)).toBe(first);

    await closeTunnel(connection.id);
    const reopened = await ensureTunnel(connection);

    expect(showMessageBox).toHaveBeenCalledTimes(1);
    expect(await roundTrip(reopened!, "again")).toBe("again");
  });

  it("does not connect when the user cancels the host key question", async () => {
    showMessageBox.mockResolvedValue(CANCEL);
    const { ensureTunnel } = await loadTunnel();

    await expect(ensureTunnel(connectionThrough())).rejects.toThrow(
      /host key for 127\.0\.0\.1:\d+ was not trusted/,
    );
    expect(sshServer.forwardCount()).toBe(0);

    // Nothing was saved: the next attempt asks again.
    showMessageBox.mockResolvedValue(TRUST);
    await expect(ensureTunnel(connectionThrough())).resolves.toEqual(
      expect.any(Number),
    );
    expect(showMessageBox).toHaveBeenCalledTimes(2);
  });

  it("reports a wrong SSH password clearly", async () => {
    showMessageBox.mockResolvedValue(TRUST);
    const { ensureTunnel } = await loadTunnel();

    await expect(
      ensureTunnel(connectionThrough({ password: "wrong" })),
    ).rejects.toThrow(
      /SSH sign-in to 127\.0\.0\.1:\d+ as "deploy" failed\. Check the SSH user and password\./,
    );
  });

  it("signs in with a passphrase-protected private key", async () => {
    showMessageBox.mockResolvedValue(TRUST);
    const keyDir = createTempDir("pg-compass-ssh-key-");
    const keyPath = path.join(keyDir, "id_ed25519");
    fs.writeFileSync(keyPath, clientKey.privateKey, "utf8");
    const { ensureTunnel } = await loadTunnel();

    const localPort = await ensureTunnel(
      connectionThrough({
        authMethod: "privateKey",
        password: undefined,
        privateKeyPath: keyPath,
        passphrase: "key-passphrase",
      }),
    );

    expect(await roundTrip(localPort!, "key")).toBe("key");
  });

  it("explains a missing private key passphrase", async () => {
    const keyDir = createTempDir("pg-compass-ssh-key-");
    const keyPath = path.join(keyDir, "id_ed25519");
    fs.writeFileSync(keyPath, clientKey.privateKey, "utf8");
    const { ensureTunnel } = await loadTunnel();

    await expect(
      ensureTunnel(
        connectionThrough({
          authMethod: "privateKey",
          privateKeyPath: keyPath,
        }),
      ),
    ).rejects.toThrow(/Could not use the SSH private key/);
  });

  it("reports when the SSH server cannot reach the database", async () => {
    showMessageBox.mockResolvedValue(TRUST);
    const closedPort = database.port;
    await database.close();
    const { ensureTunnel } = await loadTunnel();

    await expect(
      ensureTunnel(connectionThrough({}, closedPort)),
    ).rejects.toThrow(
      `could not reach the database at 127.0.0.1:${closedPort}`,
    );
    database = await startEchoServer();
  });

  it("refuses a tunnel that was closed while the host key question was open", async () => {
    let answer: (value: { response: number }) => void = () => undefined;
    showMessageBox.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const { ensureTunnel, closeTunnel } = await loadTunnel();
    const connection = connectionThrough();

    const opening = ensureTunnel(connection);
    const waiting = ensureTunnel(connection);
    await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalled());
    const closing = closeTunnel(connection.id);
    answer(TRUST);

    await expect(opening).rejects.toThrow(/closed while it was opening/);
    await expect(waiting).rejects.toThrow(/closed while it was opening/);
    await closing;
  });

  it("reconnects the SSH session after it drops", async () => {
    showMessageBox.mockResolvedValue(TRUST);
    const { ensureTunnel } = await loadTunnel();
    const localPort = await ensureTunnel(connectionThrough());
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    sshServer.dropSessions();

    await vi.waitFor(
      async () => {
        expect(await roundTrip(localPort!, "back")).toBe("back");
      },
      { timeout: 5_000, interval: 100 },
    );
    // The new session was checked against the saved key without asking.
    expect(showMessageBox).toHaveBeenCalledTimes(1);
  });

  it("opens a new tunnel when the SSH settings change", async () => {
    showMessageBox.mockResolvedValue(TRUST);
    const { ensureTunnel } = await loadTunnel();
    const firstPort = await ensureTunnel(connectionThrough());

    await expect(
      ensureTunnel(connectionThrough({ password: "wrong" })),
    ).rejects.toThrow(/SSH sign-in/);
    // The old tunnel was closed rather than kept with stale settings.
    await expect(roundTrip(firstPort!, "stale")).rejects.toThrow();
  });

  it("leaves connections without a tunnel alone", async () => {
    const { ensureTunnel } = await loadTunnel();
    const connection = connectionThrough();
    connection.ssh!.enabled = false;

    await expect(ensureTunnel(connection)).resolves.toBeUndefined();
  });
});

describe("getTunnelDestination", () => {
  const base: ConnectionConfig = {
    id: "c",
    label: "c",
    favourite: false,
    mode: "uri",
  };

  it("reads the host and port from a URI", async () => {
    const { getTunnelDestination } = await import("@/main/ssh-tunnel");
    expect(
      getTunnelDestination({
        ...base,
        uri: "postgresql://u:p@db.internal:6000/app",
      }),
    ).toEqual({ host: "db.internal", port: 6000 });
    expect(
      getTunnelDestination({ ...base, uri: "postgres://u@[::1]/app" }),
    ).toEqual({ host: "::1", port: 5432 });
  });

  it.each([
    ["postgresql://u@db/app?host=/var/run/postgresql", /not in host/],
    ["postgresql:///app", /needs a database host/],
    ["postgresql://a:1,b:2/app", /single host/],
  ])("refuses %s", async (uri, message) => {
    const { getTunnelDestination } = await import("@/main/ssh-tunnel");
    expect(() => getTunnelDestination({ ...base, uri })).toThrow(message);
  });

  it("refuses a Unix socket host", async () => {
    const { getTunnelDestination } = await import("@/main/ssh-tunnel");
    expect(() =>
      getTunnelDestination({
        ...base,
        mode: "fields",
        fields: {
          host: "/var/run/postgresql",
          port: 5432,
          database: "app",
          user: "u",
          password: "",
        },
      }),
    ).toThrow(/Unix socket/);
  });
});
