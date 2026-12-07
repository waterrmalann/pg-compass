import net from "node:net";
import {
  Client as SshClient,
  type ClientChannel,
  type ConnectConfig,
} from "ssh2";
import type { ConnectionConfig, SSHConfig } from "../shared/types/connection";
import { readConnectionFile } from "./connection-files";
import { verifyHostKey } from "./ssh-host-keys";

/**
 * SSH tunnels, one per saved connection that has one enabled (see
 * SSH_TUNNEL_ADR.md). Each tunnel is a local port forward like `ssh -L`: a
 * listener on 127.0.0.1 whose sockets are forwarded through the SSH session
 * to the database host, so node-pg and the client tools (pg_dump,
 * pg_restore, psql) all reach the database the same way.
 */

interface Destination {
  host: string;
  port: number;
}

interface Tunnel {
  /** Settings the tunnel was opened with; a change means a new tunnel. */
  signature: string;
  ssh: SSHConfig;
  destination: Destination;
  server: net.Server;
  localPort: number;
  sockets: Set<net.Socket>;
  session: SshClient | null;
  connecting: Promise<SshClient> | null;
  closed: boolean;
}

const DEFAULT_POSTGRES_PORT = 5432;
const KEEPALIVE_INTERVAL_MS = 15_000;
const KEEPALIVE_COUNT_MAX = 3;
const READY_TIMEOUT_MS = 20_000;

const tunnels = new Map<string, Promise<Tunnel>>();

/** The database host and port the SSH server forwards to. */
export function getTunnelDestination(
  connection: ConnectionConfig,
): Destination {
  if (connection.mode === "fields") {
    const fields = connection.fields;
    if (!fields) {
      throw new Error('Connection fields are required when mode is "fields".');
    }
    return parseDestinationHost(fields.host, fields.port);
  }

  let url: URL;
  try {
    url = new URL(connection.uri ?? "");
  } catch {
    throw new Error(
      "An SSH tunnel needs a connection URI with a single host, like postgresql://user@db.internal:5432/app.",
    );
  }
  const hostParameters = ["host", "hostaddr", "port"];
  if (hostParameters.some((name) => url.searchParams.has(name))) {
    throw new Error(
      "An SSH tunnel needs the database host in the URI itself, not in host, hostaddr or port parameters.",
    );
  }
  const port = url.port ? Number(url.port) : DEFAULT_POSTGRES_PORT;
  return parseDestinationHost(decodeURIComponent(url.hostname), port);
}

function parseDestinationHost(rawHost: string, port: number): Destination {
  const host = rawHost.trim().replace(/^\[(.*)\]$/, "$1");
  if (!host) {
    throw new Error(
      "An SSH tunnel needs a database host. Use the address the SSH server reaches it at, such as localhost.",
    );
  }
  if (host.startsWith("/")) {
    throw new Error(
      "An SSH tunnel cannot reach a Unix socket. Use the database's network address instead.",
    );
  }
  return { host, port };
}

function describeSshHost(ssh: SSHConfig): string {
  return ssh.port === 22 ? ssh.host : `${ssh.host}:${ssh.port}`;
}

function buildConnectConfig(ssh: SSHConfig): ConnectConfig {
  const config: ConnectConfig = {
    host: ssh.host,
    port: ssh.port,
    username: ssh.user,
    keepaliveInterval: KEEPALIVE_INTERVAL_MS,
    keepaliveCountMax: KEEPALIVE_COUNT_MAX,
    // ssh2's own ready timeout would also run while the user reads the
    // host key dialog; openSession keeps a timer that pauses for it.
    readyTimeout: 0,
  };
  if (ssh.authMethod === "password") {
    config.password = ssh.password ?? "";
    // Many servers only offer passwords through keyboard-interactive.
    config.tryKeyboard = true;
    return config;
  }

  if (!ssh.privateKeyPath?.trim()) {
    throw new Error("Choose a private key file for the SSH tunnel.");
  }
  config.privateKey = readConnectionFile(ssh.privateKeyPath, "SSH private key");
  if (ssh.passphrase) {
    config.passphrase = ssh.passphrase;
  }
  return config;
}

function describeSshError(ssh: SSHConfig, err: Error): string {
  const target = describeSshHost(ssh);
  const level = (err as { level?: string }).level;
  const code = (err as NodeJS.ErrnoException).code;

  if (level === "client-authentication") {
    const credential =
      ssh.authMethod === "password"
        ? "password"
        : "private key and its passphrase";
    return `SSH sign-in to ${target} as "${ssh.user}" failed. Check the SSH user and ${credential}.`;
  }
  if (level === "client-timeout") {
    return `Timed out connecting to the SSH host ${target}.`;
  }
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    return `The SSH host ${ssh.host} was not found.`;
  }
  if (code === "ECONNREFUSED") {
    return `The SSH host ${target} refused the connection. Check the SSH host and port.`;
  }
  return `SSH connection to ${target} failed: ${err.message}`;
}

/** Open and authenticate an SSH session, asking about unknown host keys. */
function openSession(ssh: SSHConfig): Promise<SshClient> {
  if (!ssh.host.trim()) {
    return Promise.reject(new Error("The SSH tunnel needs an SSH host."));
  }
  if (!ssh.user.trim()) {
    return Promise.reject(new Error("The SSH tunnel needs an SSH user."));
  }

  let config: ConnectConfig;
  try {
    config = buildConnectConfig(ssh);
  } catch (err) {
    return Promise.reject(err as Error);
  }

  return new Promise((resolve, reject) => {
    const session = new SshClient();
    let hostKeyRejected = false;
    let settled = false;
    let readyTimer: NodeJS.Timeout | undefined;
    const stopReadyTimer = () => clearTimeout(readyTimer);
    const startReadyTimer = () => {
      stopReadyTimer();
      readyTimer = setTimeout(() => {
        fail(
          new Error(
            `Timed out connecting to the SSH host ${describeSshHost(ssh)}.`,
          ),
        );
      }, READY_TIMEOUT_MS);
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      stopReadyTimer();
      session.end();
      reject(err);
    };

    session.on("ready", () => {
      settled = true;
      stopReadyTimer();
      resolve(session);
    });
    session.on("error", (err) => {
      if (hostKeyRejected) {
        fail(
          new Error(
            `The SSH host key for ${describeSshHost(ssh)} was not trusted, so PG Compass did not connect.`,
          ),
        );
        return;
      }
      fail(new Error(describeSshError(ssh, err)));
    });
    session.on("close", () => {
      fail(
        new Error(
          `The SSH host ${describeSshHost(ssh)} closed the connection.`,
        ),
      );
    });
    session.on(
      "keyboard-interactive",
      (_name, _instructions, _language, prompts, finish) => {
        // Only password prompts are answered; a one-time code prompt gets an
        // empty answer, so sign-in fails instead of sending the password.
        finish(
          prompts.map((prompt) =>
            /password/i.test(prompt.prompt) ? (ssh.password ?? "") : "",
          ),
        );
      },
    );

    config.hostVerifier = (key: Buffer, verify: (valid: boolean) => void) => {
      // The user may take a while to compare fingerprints.
      stopReadyTimer();
      verifyHostKey(ssh.host, ssh.port, key).then(
        (trusted) => {
          hostKeyRejected = !trusted;
          if (!settled) startReadyTimer();
          verify(trusted);
        },
        () => {
          hostKeyRejected = true;
          verify(false);
        },
      );
    };

    try {
      startReadyTimer();
      session.connect(config);
    } catch (err) {
      // ssh2 parses the private key synchronously.
      fail(
        new Error(
          `Could not use the SSH private key: ${(err as Error).message}`,
        ),
      );
    }
  });
}

function forwardChannel(
  session: SshClient,
  destination: Destination,
  sourcePort: number,
): Promise<ClientChannel> {
  return new Promise((resolve, reject) => {
    session.forwardOut(
      "127.0.0.1",
      sourcePort,
      destination.host,
      destination.port,
      (err, channel) => {
        if (err) reject(err);
        else resolve(channel);
      },
    );
  });
}

/** The tunnel's live SSH session, reconnecting after a drop. */
function getSession(tunnel: Tunnel): Promise<SshClient> {
  if (tunnel.session) return Promise.resolve(tunnel.session);
  if (tunnel.connecting) return tunnel.connecting;

  const connecting = openSession(tunnel.ssh).then((session) => {
    watchSession(tunnel, session);
    return session;
  });
  tunnel.connecting = connecting;
  const clearConnecting = () => {
    if (tunnel.connecting === connecting) tunnel.connecting = null;
  };
  connecting.then(clearConnecting, clearConnecting);
  return connecting;
}

function watchSession(tunnel: Tunnel, session: SshClient): void {
  if (tunnel.closed) {
    session.end();
    return;
  }
  tunnel.session = session;
  const forget = () => {
    if (tunnel.session === session) tunnel.session = null;
  };
  // After `ready`, errors (keepalive timeouts, resets) end the session; the
  // next database connection opens a new one.
  session.on("error", (err) => {
    console.error(`[ssh-tunnel] SSH session lost: ${err.message}`);
    forget();
  });
  session.on("close", forget);
}

async function handleLocalSocket(
  tunnel: Tunnel,
  socket: net.Socket,
): Promise<void> {
  tunnel.sockets.add(socket);
  socket.on("close", () => tunnel.sockets.delete(socket));
  // pg reports the dropped socket; nothing else to do with the error here.
  socket.on("error", () => undefined);

  try {
    const session = await getSession(tunnel);
    const channel = await forwardChannel(
      session,
      tunnel.destination,
      socket.remotePort ?? 0,
    );
    if (socket.destroyed) {
      channel.close();
      return;
    }
    channel.on("error", () => socket.destroy());
    channel.on("close", () => socket.destroy());
    socket.on("close", () => channel.close());
    socket.pipe(channel).pipe(socket);
  } catch (err) {
    console.error(
      `[ssh-tunnel] could not forward to ${tunnel.destination.host}:${tunnel.destination.port}: ${(err as Error).message}`,
    );
    socket.destroy();
  }
}

function listenOnLoopback(server: net.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve((server.address() as net.AddressInfo).port);
    });
  });
}

async function openTunnel(
  connection: ConnectionConfig,
  signature: string,
): Promise<Tunnel> {
  const ssh = connection.ssh!;
  const destination = getTunnelDestination(connection);

  // Open the session and check the SSH server can reach the database before
  // any database connection uses the tunnel, so failures read clearly.
  const session = await openSession(ssh);
  try {
    const probe = await forwardChannel(session, destination, 0);
    probe.close();
  } catch (err) {
    session.end();
    throw new Error(
      `The SSH host ${describeSshHost(ssh)} could not reach the database at ${destination.host}:${destination.port}: ${(err as Error).message}`,
    );
  }

  const server = net.createServer();
  const tunnel: Tunnel = {
    signature,
    ssh,
    destination,
    server,
    localPort: 0,
    sockets: new Set(),
    session: null,
    connecting: null,
    closed: false,
  };
  watchSession(tunnel, session);
  server.on("connection", (socket) => {
    void handleLocalSocket(tunnel, socket);
  });
  try {
    tunnel.localPort = await listenOnLoopback(server);
  } catch (err) {
    session.end();
    throw err;
  }
  return tunnel;
}

function shutDown(tunnel: Tunnel): Promise<void> {
  tunnel.closed = true;
  for (const socket of tunnel.sockets) socket.destroy();
  tunnel.session?.end();
  tunnel.session = null;
  return new Promise((resolve) => {
    tunnel.server.close(() => resolve());
  });
}

function tunnelSignature(connection: ConnectionConfig): string {
  return JSON.stringify([connection.ssh, getTunnelDestination(connection)]);
}

function tunnelClosedWhileOpening(): Error {
  return new Error(
    "The SSH tunnel was closed while it was opening, because the connection was edited, deleted or closed. Try again.",
  );
}

/**
 * Open (or reuse) the SSH tunnel for `connection` and return its local port,
 * or undefined when the connection does not use a tunnel.
 */
export async function ensureTunnel(
  connection: ConnectionConfig,
): Promise<number | undefined> {
  if (!connection.ssh?.enabled) return undefined;

  const signature = tunnelSignature(connection);
  const existing = tunnels.get(connection.id);
  if (existing) {
    // Callers waiting on a tunnel that fails to open get the same error
    // rather than opening (and asking about host keys) again.
    const tunnel = await existing;
    const isCurrent = tunnels.get(connection.id) === existing && !tunnel.closed;
    if (!isCurrent) throw tunnelClosedWhileOpening();
    if (tunnel.signature === signature) {
      return tunnel.localPort;
    }
    // The settings changed since the tunnel opened: replace it.
    if (tunnels.get(connection.id) === existing) {
      await closeTunnel(connection.id);
    }
    return ensureTunnel(connection);
  }

  const opening = openTunnel(connection, signature);
  tunnels.set(connection.id, opening);
  try {
    const tunnel = await opening;
    // Closed by an edit, delete or quit while the session was opening: the
    // port may already belong to another process.
    const isCurrent = tunnels.get(connection.id) === opening && !tunnel.closed;
    if (!isCurrent) throw tunnelClosedWhileOpening();
    return tunnel.localPort;
  } catch (err) {
    if (tunnels.get(connection.id) === opening) {
      tunnels.delete(connection.id);
    }
    throw err;
  }
}

/** Close a connection's tunnel, if it has one. */
export async function closeTunnel(connectionId: string): Promise<void> {
  const opening = tunnels.get(connectionId);
  if (!opening) return;
  tunnels.delete(connectionId);
  const tunnel = await opening.catch(() => null);
  if (tunnel) await shutDown(tunnel);
}

/** Close every tunnel (app quit). */
export async function closeAllTunnels(): Promise<void> {
  const connectionIds = Array.from(tunnels.keys());
  await Promise.all(connectionIds.map((id) => closeTunnel(id)));
}
