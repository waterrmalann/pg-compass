# Row Identity for Tables Without a Primary Key ADR

## Description

Cell and row edits find their row by primary key. Tables without one were read-only. Editing them needs another identity that can never write to the wrong row.

## Decision

- An ordinary table (`relkind = 'r'`) with no primary key and no inheritance children identifies each row by a **row location**: its `ctid` and a SHA-256 of its text form (`ROW("schema"."table".*)::text`), both read with the page.
- Locations travel beside the rows (`TableRowsResult.rowLocations`), never inside them. The query reads them by position (`rowMode: "array"`), so they cannot collide with a column name and are never displayed, copied or exported.
- A write runs in its own transaction: it checks the relation is still an ordinary table, then runs `UPDATE ONLY … WHERE ctid = $n::tid AND <hash> = $m RETURNING <location>, *`. Zero rows matched is an error asking the user to refresh; more than one rolls back, as for primary keys. The returned location replaces the old one, so a second edit, or an Undo, of the same row works without a refresh.
- Views, foreign tables, partitioned parents and inheritance parents get no locations: a view has no `ctid`, a foreign table's belongs to the remote server, and a parent's rows live in several heaps that number their rows independently. A partition opened directly is an ordinary table and is editable.
- A projection keeps the Data tab read-only, as before.
- Inline cell edit and the row edit dialog use locations. Single-row delete stays primary-key only: its one caller undoes an insert, which is unchanged. Bulk filtered delete is unaffected.
- A unique index over NOT NULL columns is not used as an identity. It would change what `primaryKey` means across ordering, locked key fields, the `· pk` label and insert Undo, for tables that are rare in practice.

## Rationale

A `ctid` alone is unsafe: after VACUUM FULL, CLUSTER or TRUNCATE, or once a deleted row's slot is reused, the same location can hold a different row, and a write would land on it silently. Requiring the content hash to match means a write only lands on a row that still holds exactly what the user saw. Identical duplicate rows share a hash, and editing either one leaves the same result. `ONLY` keeps a location from matching a row in a child table created after the page loaded.

## Status

Accepted — 2026-12-07.

## Consequences

- Any change to a row since it was loaded, including one that changes nothing visible (a trigger touching a column, a same-value update), makes its location stale; the user refreshes and retries.
- Adding or dropping a column changes every row's text form, so all loaded locations go stale.
- The hash depends on output settings such as `TimeZone`, `DateStyle` and `bytea_output`. Pool connections share them, so reads and writes agree; a server-side per-role or per-database change between load and save makes locations stale (safe, not wrong).
- Each page read hashes every row of such a table; very wide rows cost more to read.
- Inserts into a table without a primary key still offer no Undo.
