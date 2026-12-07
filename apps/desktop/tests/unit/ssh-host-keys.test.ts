import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTempDir } from "../support/store";

const { showMessageBox } = vi.hoisted(() => ({ showMessageBox: vi.fn() }));

vi.mock("electron", () => ({
  app: { getPath: vi.fn() },
  ipcMain: { on: vi.fn(), handle: vi.fn() },
  BrowserWindow: { getFocusedWindow: () => null },
  dialog: { showMessageBox },
}));

/** An SSH public key blob: length-prefixed algorithm name, then key bytes. */
function keyBlob(algorithm: string, seed: string): Buffer {
  const name = Buffer.from(algorithm, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(name.length);
  return Buffer.concat([length, name, Buffer.from(seed)]);
}

const ORIGINAL_KEY = keyBlob("ssh-ed25519", "original");
const NEW_KEY = keyBlob("ssh-ed25519", "replacement");

describe("SSH host key trust", () => {
  beforeEach(() => {
    vi.resetModules();
    showMessageBox.mockReset();
    process.env.PG_COMPASS_STORE_DIR = createTempDir("pg-compass-hosts-");
  });

  it("formats fingerprints like OpenSSH", async () => {
    const { fingerprintHostKey, readHostKeyType } =
      await import("@/main/ssh-host-keys");
    const digest = createHash("sha256")
      .update(ORIGINAL_KEY)
      .digest("base64")
      .replace(/=+$/, "");

    expect(fingerprintHostKey(ORIGINAL_KEY)).toBe(`SHA256:${digest}`);
    expect(readHostKeyType(ORIGINAL_KEY)).toBe("ssh-ed25519");
    expect(readHostKeyType(Buffer.from([0, 0]))).toBe("unknown");
  });

  it("trusts a saved key without asking", async () => {
    showMessageBox.mockResolvedValue({ response: 1 });
    const { verifyHostKey } = await import("@/main/ssh-host-keys");

    expect(await verifyHostKey("Bastion.example.com", 22, ORIGINAL_KEY)).toBe(
      true,
    );
    expect(await verifyHostKey("bastion.example.com", 22, ORIGINAL_KEY)).toBe(
      true,
    );
    expect(showMessageBox).toHaveBeenCalledTimes(1);
  });

  it("keeps keys per host and port", async () => {
    showMessageBox.mockResolvedValue({ response: 1 });
    const { verifyHostKey } = await import("@/main/ssh-host-keys");

    await verifyHostKey("bastion", 22, ORIGINAL_KEY);
    await verifyHostKey("bastion", 2222, ORIGINAL_KEY);

    expect(showMessageBox).toHaveBeenCalledTimes(2);
  });

  it("warns about a changed key and keeps the old one unless trusted", async () => {
    showMessageBox.mockResolvedValueOnce({ response: 1 });
    const { verifyHostKey, fingerprintHostKey } =
      await import("@/main/ssh-host-keys");
    await verifyHostKey("bastion", 22, ORIGINAL_KEY);

    showMessageBox.mockResolvedValueOnce({ response: 0 });
    expect(await verifyHostKey("bastion", 22, NEW_KEY)).toBe(false);

    const warning = showMessageBox.mock
      .calls[1]![0] as Electron.MessageBoxOptions;
    expect(warning.type).toBe("warning");
    expect(warning.message).toBe("The SSH host key for bastion has changed");
    expect(warning.detail).toContain(fingerprintHostKey(ORIGINAL_KEY));
    expect(warning.detail).toContain(fingerprintHostKey(NEW_KEY));
    expect(warning.defaultId).toBe(0);

    // The original key is still the trusted one.
    expect(await verifyHostKey("bastion", 22, ORIGINAL_KEY)).toBe(true);
    expect(showMessageBox).toHaveBeenCalledTimes(2);

    showMessageBox.mockResolvedValueOnce({ response: 1 });
    expect(await verifyHostKey("bastion", 22, NEW_KEY)).toBe(true);
    expect(await verifyHostKey("bastion", 22, NEW_KEY)).toBe(true);
    expect(showMessageBox).toHaveBeenCalledTimes(3);
  });

  it("asks once for concurrent sessions to the same new host", async () => {
    let answer: (value: { response: number }) => void = () => undefined;
    showMessageBox.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const { verifyHostKey } = await import("@/main/ssh-host-keys");

    const first = verifyHostKey("bastion", 22, ORIGINAL_KEY);
    const second = verifyHostKey("bastion", 22, ORIGINAL_KEY);
    answer({ response: 1 });

    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(showMessageBox).toHaveBeenCalledTimes(1);
  });
});
