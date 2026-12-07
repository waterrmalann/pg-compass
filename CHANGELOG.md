# Changelog

Notable changes to PG Compass. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/).

## [0.11.0] - 2026-12-07

### Added

- **SSH tunnels.** Connect through a bastion host with a password, keyboard-interactive or private key sign-in. Host keys are trusted on first use, pinned per host and port, and you are warned if one changes. The tunnel is shared by queries, `pg_dump`, `pg_restore` and `psql`, keeps itself alive and reconnects after a drop.
- **Undo in toasts** for reversible actions: deleting a saved connection, cell and row edits, row inserts and trigger toggles.
- **Enum autocomplete in the query filter.** Enum labels (including through domains) are suggested after comparison operators and inside `IN` / `NOT IN` lists.
- **Map picker in the row form.** Geometry and geography fields have a map button that fills the field with WKT.
- **Query timeout setting** (default 30 s). It only tightens limits the server already sets.
- Tables without a primary key can now be edited.

### Changed

- Large databases open much faster. Table sizes are now estimated from the catalog rather than read from disk; with 1,500 tables, the schema load went from over a minute to under a tenth of a second. A table that has never been vacuumed or analyzed shows no size.
- Database sizes in the Users view are shown as estimates.

### Fixed

- A restore that failed and was rolled back reported success, leaving the target database empty. It now reports pg_restore's error.
- An update whose key matched more than one row (for example in inherited tables) changed every match before reporting an error. It now rolls back unless exactly one row changes.
- `date` and `timestamp` values were shown and copied shifted to UTC in time zones east of UTC.
- Ctrl+R in the SQL editor, filter editor or `psql` terminal reloaded the window and lost open tabs.
- Saving an unchanged JSON string failed, and a JSON string like `"123"` was saved as a number.
- The map editor could save the last valid point when a coordinate was invalid, and read `40abc` as `40`.
- Geography edits from the map editor were sent with a geometry cast.
- Paging in the Query tab re-ran edited SQL that had never been run, instead of the query that produced the results.
- A database name in a pasted connection URI was not percent-decoded (`app%20db`).
- An insert with no value for a column wrote `NULL` over the column default.
- A dropped connection could crash the app; broken clients are now discarded.
- Read-only transactions could leak session settings; they now roll back.
- The connection test left a client open when it failed.
- SQL dumps could count a row twice.
- A late row update could overwrite a different row after paging.
- The role list lost its selected tab on refresh.
- `pg_dump` and `pg_restore` are now found beside `psql` and in their usual install folders.

[0.11.0]: https://github.com/waterrmalann/pg-compass/compare/v0.10.0...v0.11.0
