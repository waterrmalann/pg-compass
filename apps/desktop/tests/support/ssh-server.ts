import net from "node:net";
import { Server, utils, type Connection, type ParsedKey } from "ssh2";

/**
 * An in-process SSH server for tunnel tests: accepts one user by password or
 * public key and forwards `direct-tcpip` channels like sshd's AllowTcpForwarding.
 */
export interface TestSshServer {
  port: number;
  /** The server's host key blob, as clients see it. */
  hostKey: Buffer;
  /** Number of forwarded channels opened so far. */
  forwardCount: () => number;
  /** End every client session (simulates a dropped SSH connection). */
  dropSessions: () => void;
  close: () => Promise<void>;
}

export interface TestSshServerOptions {
  username: string;
  password?: string;
  /** OpenSSH-format public key accepted for public key sign-in. */
  authorizedKey?: string;
}

function parseOne(key: string): ParsedKey {
  const parsed = utils.parseKey(key);
  if (parsed instanceof Error) throw parsed;
  return Array.isArray(parsed) ? parsed[0]! : parsed;
}

export async function startTestSshServer(
  options: TestSshServerOptions,
): Promise<TestSshServer> {
  const hostKeyPair = utils.generateKeyPairSync("ed25519");
  const hostKey = parseOne(hostKeyPair.public).getPublicSSH();
  const authorizedKey = options.authorizedKey
    ? parseOne(options.authorizedKey)
    : undefined;
  const sessions = new Set<Connection>();
  let forwards = 0;

  const server = new Server({ hostKeys: [hostKeyPair.private] }, (client) => {
    sessions.add(client);
    client.on("close", () => sessions.delete(client));
    client.on("error", () => undefined);

    client.on("authentication", (ctx) => {
      if (ctx.username !== options.username) {
        ctx.reject();
        return;
      }
      if (
        ctx.method === "password" &&
        options.password !== undefined &&
        ctx.password === options.password
      ) {
        ctx.accept();
        return;
      }
      if (
        ctx.method === "publickey" &&
        authorizedKey &&
        ctx.key.algo === authorizedKey.type &&
        ctx.key.data.equals(authorizedKey.getPublicSSH())
      ) {
        // Without a signature the client is only asking whether the key
        // would be accepted.
        if (!ctx.signature) {
          ctx.accept();
          return;
        }
        const verified =
          authorizedKey.verify(ctx.blob!, ctx.signature, ctx.hashAlgo) === true;
        if (verified) ctx.accept();
        else ctx.reject();
        return;
      }
      ctx.reject(["password", "publickey"]);
    });

    client.on("ready", () => {
      client.on("tcpip", (accept, reject, info) => {
        const upstream = net.connect(info.destPort, info.destIP);
        let accepted = false;
        upstream.once("connect", () => {
          accepted = true;
          forwards += 1;
          const channel = accept();
          channel.on("error", () => upstream.destroy());
          channel.on("close", () => upstream.destroy());
          upstream.on("close", () => channel.close());
          channel.pipe(upstream).pipe(channel);
        });
        upstream.on("error", () => {
          if (!accepted) reject();
        });
      });
    });
  });

  const port = await new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve((server.address() as net.AddressInfo).port);
    });
  });

  return {
    port,
    hostKey,
    forwardCount: () => forwards,
    dropSessions: () => {
      for (const session of sessions) session.end();
    },
    close: () =>
      new Promise((resolve) => {
        for (const session of sessions) session.end();
        server.close(() => resolve());
      }),
  };
}

/** A new OpenSSH-format ed25519 key pair, optionally passphrase-protected. */
export function generateClientKey(passphrase?: string): {
  privateKey: string;
  publicKey: string;
} {
  const pair = passphrase
    ? utils.generateKeyPairSync("ed25519", {
        passphrase,
        cipher: "aes256-ctr",
        rounds: 16,
      })
    : utils.generateKeyPairSync("ed25519");
  return { privateKey: pair.private, publicKey: pair.public };
}
