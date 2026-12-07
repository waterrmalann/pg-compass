import { createHash } from "node:crypto";
import { BrowserWindow, dialog } from "electron";
import Store from "electron-store";
import { resolveStoreOptions } from "./store-config";

/**
 * Trusted SSH host keys, like OpenSSH's known_hosts: the first connection to
 * a host asks the user to trust its key; later connections must present the
 * same key, or the user is warned before anything is sent.
 */

interface TrustedHostKey {
  /** Key algorithm, e.g. `ssh-ed25519`. */
  keyType: string;
  /** The key blob, base64. */
  publicKey: string;
}

interface KnownHostsSchema {
  hosts: Record<string, TrustedHostKey>;
}

// Created per call so a changed store directory (tests) is always honoured;
// host keys are only read when an SSH session opens.
function openKnownHostsStore(): Store<KnownHostsSchema> {
  return new Store<KnownHostsSchema>({
    ...resolveStoreOptions({ name: "ssh-known-hosts" }),
    defaults: { hosts: {} },
  });
}

/** OpenSSH's `[host]:port` form. */
function hostEntryName(host: string, port: number): string {
  return `[${host.toLowerCase()}]:${port}`;
}

/** OpenSSH-style fingerprint: `SHA256:` and the unpadded base64 digest. */
export function fingerprintHostKey(publicKey: Buffer): string {
  const digest = createHash("sha256").update(publicKey).digest("base64");
  return `SHA256:${digest.replace(/=+$/, "")}`;
}

/** The algorithm name at the start of an SSH public key blob. */
export function readHostKeyType(publicKey: Buffer): string {
  if (publicKey.length < 4) return "unknown";
  const length = publicKey.readUInt32BE(0);
  if (length <= 0 || 4 + length > publicKey.length) return "unknown";
  return publicKey.subarray(4, 4 + length).toString("ascii");
}

export interface HostKeyQuestion {
  host: string;
  port: number;
  keyType: string;
  fingerprint: string;
  /** Set when a different key was trusted before. */
  previousFingerprint?: string;
}

async function askUserToTrust(question: HostKeyQuestion): Promise<boolean> {
  const hostLabel =
    question.port === 22 ? question.host : `${question.host}:${question.port}`;
  const keyLine = `${question.keyType} key fingerprint:\n${question.fingerprint}`;

  const options: Electron.MessageBoxOptions = question.previousFingerprint
    ? {
        type: "warning",
        title: "SSH host key changed",
        message: `The SSH host key for ${hostLabel} has changed`,
        detail:
          "Someone may be intercepting the connection, or the server may have been reinstalled. Only trust the new key if you know why it changed.\n\n" +
          `Trusted before:\n${question.previousFingerprint}\n\nNew ${keyLine}`,
        buttons: ["Cancel", "Trust new key"],
      }
    : {
        type: "question",
        title: "Trust SSH host",
        message: `Trust the SSH host ${hostLabel}?`,
        detail:
          "PG Compass hasn't connected to this host before. Check that the fingerprint matches the server's before you trust it.\n\n" +
          keyLine,
        buttons: ["Cancel", "Trust and connect"],
      };
  options.defaultId = 0;
  options.cancelId = 0;
  options.noLink = true;

  const window = BrowserWindow.getFocusedWindow();
  const result = window
    ? await dialog.showMessageBox(window, options)
    : await dialog.showMessageBox(options);
  return result.response === 1;
}

// Several pooled connections can open sessions to the same new host at
// once; they share one question instead of stacking dialogs.
const pendingQuestions = new Map<string, Promise<boolean>>();

/**
 * Decide whether `publicKey` may be trusted for `host:port`: true for the
 * saved key, otherwise the user's answer (saved when they trust it).
 */
export async function verifyHostKey(
  host: string,
  port: number,
  publicKey: Buffer,
): Promise<boolean> {
  const entryName = hostEntryName(host, port);
  const encodedKey = publicKey.toString("base64");
  const trusted = openKnownHostsStore().get("hosts")[entryName];
  if (trusted?.publicKey === encodedKey) return true;

  const questionKey = `${entryName} ${encodedKey}`;
  let answer = pendingQuestions.get(questionKey);
  if (!answer) {
    const question: HostKeyQuestion = {
      host,
      port,
      keyType: readHostKeyType(publicKey),
      fingerprint: fingerprintHostKey(publicKey),
      previousFingerprint: trusted
        ? fingerprintHostKey(Buffer.from(trusted.publicKey, "base64"))
        : undefined,
    };
    answer = askUserToTrust(question).finally(() => {
      pendingQuestions.delete(questionKey);
    });
    pendingQuestions.set(questionKey, answer);
  }

  const accepted = await answer;
  if (accepted) {
    const store = openKnownHostsStore();
    store.set("hosts", {
      ...store.get("hosts"),
      [entryName]: {
        keyType: readHostKeyType(publicKey),
        publicKey: encodedKey,
      },
    });
  }
  return accepted;
}
