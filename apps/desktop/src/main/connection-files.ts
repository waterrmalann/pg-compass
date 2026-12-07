import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Matches a Windows UNC path (`\\server\share\...`) or its POSIX-style
// double-slash alias (`//server/share/...`), but not a normal absolute path
// (`/etc/...`) or the `\\?\` local extended-length prefix. A bare
// `fs.readFileSync` on a UNC path makes the OS open an SMB connection to
// whatever host the string names — a known technique (forced NTLM
// authentication / SMB relay) for leaking or relaying the current user's
// Windows credentials to an attacker-controlled server, and on any OS it's
// an oracle for probing arbitrary network-reachable paths. Certificate and
// key paths are meant to name a local file, so network paths are rejected.
const UNC_PATH_PATTERN = /^\\\\[^?\\]|^\/\/[^/]/;

/**
 * Read a local file named in a connection's settings (SSL certificates, SSH
 * private keys). `~` expands to the home directory; network paths are refused.
 */
export function readConnectionFile(filePath: string, label: string): string {
  const trimmed = filePath.trim();
  if (UNC_PATH_PATTERN.test(trimmed)) {
    throw new Error(
      `${label} path must be a local file path, not a network (UNC) path: "${filePath}".`,
    );
  }
  const resolvedPath = resolveUserPath(trimmed);
  try {
    return fs.readFileSync(resolvedPath, "utf8");
  } catch (err) {
    const message = (err as Error).message;
    throw new Error(
      `Could not read ${label} file at "${filePath}": ${message}`,
    );
  }
}

function resolveUserPath(filePath: string): string {
  if (filePath === "~") {
    return os.homedir();
  }

  if (filePath.startsWith(`~${path.sep}`) || filePath.startsWith("~/")) {
    return path.join(os.homedir(), filePath.slice(2));
  }

  return filePath;
}
