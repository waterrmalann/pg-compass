# SSH Tunnel ADR

## Description

Databases behind a bastion host are only reachable through SSH. Connections have stored an `ssh` setting since the start, but nothing used it, so the form section was hidden. This record covers the real tunnel. It replaces the SSH amendment in `CONNECTION_MANAGEMENT_ADR.md`.

## Decision

- **A local port forward per connection, like `ssh -L`.** The main process opens an SSH session with `ssh2` (pure JavaScript, no native build). It also listens on an ephemeral port on `127.0.0.1` and forwards each socket over a `direct-tcpip` channel to the database host and port. The database host is the address the SSH server uses to reach it, so `localhost` means the bastion itself.
- **Every path uses the same tunnel.**
  - node-pg (pooled, dedicated and per-database clients) keeps the real database host in its config, and only the socket is pointed at the tunnel through pg's `stream` option.
    - TLS checks the certificate against the real host, including an IP address host, through an explicit `checkServerIdentity`.
    - A URI is expanded into explicit settings first, because its `sslmode` would otherwise replace the TLS options.
  - `pg_dump`, `pg_restore` and `psql` get `hostaddr=127.0.0.1` and the tunnel's port, so libpq connects to the tunnel but verifies against `host`.
  - No path ever connects straight to the database host when a tunnel is set. Building a tunnelled config without an open tunnel throws an error.
- **Host keys are trusted on first use and pinned.** The first connection to an SSH host shows a native dialog with the key type and its OpenSSH-style `SHA256:` fingerprint. If the user trusts it, the key is saved per `[host]:port` in the `ssh-known-hosts` store. A different key later shows a warning that has both fingerprints, with Cancel as the default button. Nothing is sent before the key is accepted, and sessions that open at the same time share one question.
- **Sign-in methods.** Password authentication also answers keyboard-interactive password prompts, because many servers only offer that. Other prompts, such as one-time codes, get an empty answer, so two-factor sign-in is not supported. Private key authentication reads the key file with an optional passphrase, refusing network paths as SSL files do. The SSH password and passphrase are encrypted like other secrets.
- **Lifecycle.**
  - A tunnel opens when its connection is first used and is shared by everything using that connection.
  - Opening checks that the SSH server can reach the database, so a bad host fails with a clear message.
  - The 20 s sign-in timeout pauses while the host key dialog is open.
  - Keepalives run every 15 s. A dropped session is reopened by the next database connection.
  - Editing or deleting the connection, or quitting, closes the tunnel.
  - Changed settings replace it.
  - A tunnel closed while it was still opening is never handed out: its port may already belong to another process. A pool resolved before an edit is rebuilt from the new settings, and an edit is saved before the old pool and tunnel close.
- **Not supported:** jump hosts, `~/.ssh/config`, ssh-agent, Unix-socket database hosts and multi-host URIs. A URI that names the host in `host`, `hostaddr` or `port` parameters is refused with an explanation.

## Rationale

- A local port is the one mechanism that also serves the libpq tools, which can only dial an address. Using it for node-pg too means one code path to test.
- Without host-key checking, a tunnel is open to an attacker in the middle. Trust on first use matches what OpenSSH users expect, and a native dialog can ask from any call site (pool, backup, shell) without new IPC.
- The pinned keys live in their own store rather than reading `~/.ssh/known_hosts`. Its hashed and wildcard formats would add parsing for little gain, and PG Compass never writes to the user's SSH files.

## Status

Accepted.

## Consequences

- While a tunnel is open, other local processes can connect to its loopback port, as with `ssh -L`. They still need the database credentials.
- Read-only mode, the query timeout and every other guard apply unchanged, because only the transport differs.
- PGlite serves one connection at a time, so the integration suite exercises dedicated and per-database clients through the tunnel on PostgreSQL only. Tests use an in-process `ssh2` server, so CI needs no SSH infrastructure.
- `ssh2` is a runtime dependency that ships unbundled beside `pg`. Its optional native speedups are not built, so it uses its JavaScript fallbacks.
