import {
  CTID_PATTERN,
  ROW_HASH_PATTERN,
  type DeleteRowParams,
  type DeleteRowsParams,
  type InsertRowParams,
  type UpdateCellParams,
  type UpdateRowParams,
} from "../../shared/types/table-data";
import {
  MAX_QUERY_DSL_LENGTH,
  type UnknownRecord,
  asBoolean,
  asRecord,
  asString,
  assertAllowedKeys,
  assertSerializedSize,
  validateStringArray,
  validateTableIdentity,
} from "./primitives";

export function validateInsertRowParams(value: unknown): InsertRowParams {
  assertSerializedSize(value, "insertRow");
  const params = asRecord(value, "insertRow");
  assertAllowedKeys(params, "insertRow", [
    "connectionId",
    "schema",
    "table",
    "changes",
  ]);
  asString(params.connectionId, "insertRow.connectionId");
  asString(params.schema, "insertRow.schema");
  asString(params.table, "insertRow.table");
  if (!Array.isArray(params.changes) || params.changes.length > 1_600) {
    throw new TypeError("insertRow.changes must contain at most 1600 changes.");
  }
  params.changes.forEach((change, index) => {
    const record = asRecord(change, `insertRow.changes[${index}]`);
    assertAllowedKeys(record, `insertRow.changes[${index}]`, [
      "column",
      "pgCast",
      "newValue",
      "setNull",
    ]);
    asString(record.column, `insertRow.changes[${index}].column`);
    asString(record.pgCast, `insertRow.changes[${index}].pgCast`);
    asBoolean(record.setNull, `insertRow.changes[${index}].setNull`);
    // See validateUpdateCellParams: a dropped `newValue` would be bound as
    // NULL, silently overriding the column default instead of failing.
    if (!record.setNull && record.newValue === undefined) {
      throw new TypeError(
        `insertRow.changes[${index}].newValue is required when setNull is false.`,
      );
    }
  });
  return value as InsertRowParams;
}

/**
 * A row is identified by its primary key, or — where `allowRowLocation` is
 * set, for a table without one — by its `rowLocation` (ctid and content
 * hash) with empty key arrays. Never both.
 */
function validateRowIdentity(
  record: UnknownRecord,
  name: string,
  extraKeys: readonly string[],
  options: { allowRowLocation: boolean },
): void {
  const identityKeys = options.allowRowLocation
    ? ["pkColumns", "pkValues", "rowLocation"]
    : ["pkColumns", "pkValues"];
  assertAllowedKeys(record, name, [
    "connectionId",
    "schema",
    "table",
    ...identityKeys,
    ...extraKeys,
  ]);
  asString(record.connectionId, `${name}.connectionId`);
  asString(record.schema, `${name}.schema`);
  asString(record.table, `${name}.table`);
  const pkColumns = validateStringArray(record.pkColumns, `${name}.pkColumns`);

  if (record.rowLocation !== undefined) {
    const location = asRecord(record.rowLocation, `${name}.rowLocation`);
    assertAllowedKeys(location, `${name}.rowLocation`, ["ctid", "rowHash"]);
    const ctid = asString(location.ctid, `${name}.rowLocation.ctid`, {
      maxLength: 20,
    });
    if (!CTID_PATTERN.test(ctid)) {
      throw new TypeError(`${name}.rowLocation.ctid must look like (0,1).`);
    }
    const rowHash = asString(location.rowHash, `${name}.rowLocation.rowHash`, {
      maxLength: 64,
    });
    if (!ROW_HASH_PATTERN.test(rowHash)) {
      throw new TypeError(
        `${name}.rowLocation.rowHash must be a SHA-256 hex digest.`,
      );
    }
    const keyIsEmpty =
      pkColumns.length === 0 &&
      Array.isArray(record.pkValues) &&
      record.pkValues.length === 0;
    if (!keyIsEmpty) {
      throw new TypeError(
        `${name} must identify the row by pkColumns or rowLocation, not both.`,
      );
    }
    return;
  }

  if (pkColumns.length === 0) {
    throw new TypeError(`${name}.pkColumns must not be empty.`);
  }
  if (
    !Array.isArray(record.pkValues) ||
    record.pkValues.length !== pkColumns.length
  ) {
    throw new TypeError(`${name}.pkValues must match ${name}.pkColumns.`);
  }
}

export function validateUpdateCellParams(value: unknown): UpdateCellParams {
  assertSerializedSize(value, "updateCell");
  const params = asRecord(value, "updateCell");
  validateRowIdentity(
    params,
    "updateCell",
    ["column", "pgCast", "newValue", "setNull"],
    { allowRowLocation: true },
  );
  asString(params.column, "updateCell.column");
  asString(params.pgCast, "updateCell.pgCast");
  asBoolean(params.setNull, "updateCell.setNull");
  // `pg` treats a JS `undefined` value the same as `null` — without this
  // check, a caller bug that drops `newValue` (e.g. a race that reads it
  // before a debounced input finishes) would silently write NULL instead
  // of failing loudly, since `setNull: false` + `newValue: undefined`
  // would otherwise sail through unnoticed.
  if (!params.setNull && params.newValue === undefined) {
    throw new TypeError(
      "updateCell.newValue is required when updateCell.setNull is false.",
    );
  }
  return value as UpdateCellParams;
}

export function validateUpdateRowParams(value: unknown): UpdateRowParams {
  assertSerializedSize(value, "updateRow");
  const params = asRecord(value, "updateRow");
  validateRowIdentity(params, "updateRow", ["changes"], {
    allowRowLocation: true,
  });
  if (
    !Array.isArray(params.changes) ||
    params.changes.length === 0 ||
    params.changes.length > 128
  ) {
    throw new TypeError("updateRow.changes must contain 1 to 128 changes.");
  }
  params.changes.forEach((change, index) => {
    const record = asRecord(change, `updateRow.changes[${index}]`);
    assertAllowedKeys(record, `updateRow.changes[${index}]`, [
      "column",
      "pgCast",
      "newValue",
      "setNull",
    ]);
    asString(record.column, `updateRow.changes[${index}].column`);
    asString(record.pgCast, `updateRow.changes[${index}].pgCast`);
    asBoolean(record.setNull, `updateRow.changes[${index}].setNull`);
    // See the matching check in validateUpdateCellParams: `pg` treats
    // `undefined` the same as `null`, so this must be rejected explicitly
    // rather than silently writing NULL for a value that was never sent.
    if (!record.setNull && record.newValue === undefined) {
      throw new TypeError(
        `updateRow.changes[${index}].newValue is required when setNull is false.`,
      );
    }
  });
  return value as UpdateRowParams;
}

export function validateDeleteRowParams(value: unknown): DeleteRowParams {
  assertSerializedSize(value, "deleteRow");
  const params = asRecord(value, "deleteRow");
  validateRowIdentity(params, "deleteRow", [], { allowRowLocation: false });
  return value as DeleteRowParams;
}

export function validateDeleteRowsParams(value: unknown): DeleteRowsParams {
  const params = validateTableIdentity(value, "deleteRows", ["filter"]);
  asString(params.filter, "deleteRows.filter", {
    maxLength: MAX_QUERY_DSL_LENGTH,
    allowEmpty: true,
  });
  return value as DeleteRowsParams;
}
