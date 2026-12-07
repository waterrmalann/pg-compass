import type {
  AlterRoleInput,
  CloneRoleInput,
  CreateRoleInput,
  MembershipInput,
  RenameRoleInput,
  SetDbAccessLevelInput,
  TableRestrictionInput,
} from "../../shared/types/roles";
import {
  asBoolean,
  asInteger,
  asOptionalBoolean,
  asOptionalString,
  asPgIdentifier,
  asRecord,
  asString,
  assertAllowedKeys,
  assertSerializedSize,
} from "./primitives";

const ACCESS_LEVELS = ["none", "readonly", "readwrite"];

function asAccessLevel(value: unknown, name: string): void {
  if (typeof value !== "string" || !ACCESS_LEVELS.includes(value)) {
    throw new TypeError(`${name} must be none/readonly/readwrite.`);
  }
}

function asOptionalRoleNameList(
  value: unknown,
  name: string,
): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 64) {
    throw new TypeError(`${name} must be an array of at most 64 role names.`);
  }
  return value.map((item, index) => asPgIdentifier(item, `${name}[${index}]`));
}

export function validateCreateRoleInput(value: unknown): CreateRoleInput {
  assertSerializedSize(value, "createRole");
  const input = asRecord(value, "createRole");
  assertAllowedKeys(input, "createRole", [
    "connectionId",
    "name",
    "password",
    "login",
    "createRole",
    "createDb",
    "inherit",
    "connectionLimit",
    "validUntil",
    "membershipRoles",
  ]);
  asString(input.connectionId, "createRole.connectionId");
  asPgIdentifier(input.name, "createRole.name");
  asOptionalString(input.password, "createRole.password", {
    maxLength: 1_000,
    allowEmpty: true,
  });
  asBoolean(input.login, "createRole.login");
  asOptionalBoolean(input.createRole, "createRole.createRole");
  asOptionalBoolean(input.createDb, "createRole.createDb");
  asOptionalBoolean(input.inherit, "createRole.inherit");
  if (input.connectionLimit !== undefined) {
    asInteger(
      input.connectionLimit,
      "createRole.connectionLimit",
      -1,
      1_000_000,
    );
  }
  asOptionalString(input.validUntil, "createRole.validUntil", {
    maxLength: 64,
    allowEmpty: true,
  });
  asOptionalRoleNameList(input.membershipRoles, "createRole.membershipRoles");
  return value as CreateRoleInput;
}

export function validateAlterRoleInput(value: unknown): AlterRoleInput {
  assertSerializedSize(value, "alterRole");
  const input = asRecord(value, "alterRole");
  assertAllowedKeys(input, "alterRole", [
    "connectionId",
    "name",
    "password",
    "login",
    "createRole",
    "createDb",
    "connectionLimit",
    "validUntil",
  ]);
  asString(input.connectionId, "alterRole.connectionId");
  asPgIdentifier(input.name, "alterRole.name");
  if (input.password !== undefined && input.password !== null) {
    asString(input.password, "alterRole.password", {
      maxLength: 1_000,
      allowEmpty: true,
    });
  }
  asOptionalBoolean(input.login, "alterRole.login");
  asOptionalBoolean(input.createRole, "alterRole.createRole");
  asOptionalBoolean(input.createDb, "alterRole.createDb");
  if (input.connectionLimit !== undefined) {
    asInteger(
      input.connectionLimit,
      "alterRole.connectionLimit",
      -1,
      1_000_000,
    );
  }
  if (input.validUntil !== undefined && input.validUntil !== null) {
    asString(input.validUntil, "alterRole.validUntil", {
      maxLength: 64,
      allowEmpty: true,
    });
  }
  return value as AlterRoleInput;
}

export function validateMembershipInput(value: unknown): MembershipInput {
  assertSerializedSize(value, "membershipInput");
  const input = asRecord(value, "membershipInput");
  assertAllowedKeys(input, "membershipInput", [
    "connectionId",
    "memberName",
    "parentRoleName",
    "withAdminOption",
  ]);
  asString(input.connectionId, "membershipInput.connectionId");
  asPgIdentifier(input.memberName, "membershipInput.memberName");
  asPgIdentifier(input.parentRoleName, "membershipInput.parentRoleName");
  asOptionalBoolean(input.withAdminOption, "membershipInput.withAdminOption");
  return value as MembershipInput;
}

export function validateDropRoleInput(value: unknown): {
  connectionId: string;
  name: string;
} {
  assertSerializedSize(value, "dropRoleInput");
  const input = asRecord(value, "dropRoleInput");
  assertAllowedKeys(input, "dropRoleInput", ["connectionId", "name"]);
  asString(input.connectionId, "dropRoleInput.connectionId");
  asPgIdentifier(input.name, "dropRoleInput.name");
  return value as { connectionId: string; name: string };
}

export function validateAlterRolePasswordInput(value: unknown): {
  connectionId: string;
  name: string;
  password: string;
} {
  assertSerializedSize(value, "alterRolePasswordInput");
  const input = asRecord(value, "alterRolePasswordInput");
  assertAllowedKeys(input, "alterRolePasswordInput", [
    "connectionId",
    "name",
    "password",
  ]);
  asString(input.connectionId, "alterRolePasswordInput.connectionId");
  asPgIdentifier(input.name, "alterRolePasswordInput.name");
  asString(input.password, "alterRolePasswordInput.password", {
    maxLength: 1_000,
    allowEmpty: true,
  });
  return value as { connectionId: string; name: string; password: string };
}

export function validateAlterRoleCommentInput(value: unknown): {
  connectionId: string;
  name: string;
  comment: string | null;
} {
  assertSerializedSize(value, "alterRoleCommentInput");
  const input = asRecord(value, "alterRoleCommentInput");
  assertAllowedKeys(input, "alterRoleCommentInput", [
    "connectionId",
    "name",
    "comment",
  ]);
  asString(input.connectionId, "alterRoleCommentInput.connectionId");
  asPgIdentifier(input.name, "alterRoleCommentInput.name");
  if (input.comment !== null) {
    asString(input.comment, "alterRoleCommentInput.comment", {
      maxLength: 10_000,
      allowEmpty: true,
    });
  }
  return value as {
    connectionId: string;
    name: string;
    comment: string | null;
  };
}

export function validateRolesSnapshotInput(value: unknown): {
  connectionId: string;
  targetUser?: string;
} {
  assertSerializedSize(value, "rolesSnapshotInput");
  const record = asRecord(value, "rolesSnapshotInput");
  assertAllowedKeys(record, "rolesSnapshotInput", [
    "connectionId",
    "targetUser",
  ]);
  asString(record.connectionId, "rolesSnapshotInput.connectionId");
  if (record.targetUser !== undefined) {
    asPgIdentifier(record.targetUser, "rolesSnapshotInput.targetUser");
  }
  return value as { connectionId: string; targetUser?: string };
}

export function validateSetDbAccessLevelInput(
  value: unknown,
): SetDbAccessLevelInput {
  assertSerializedSize(value, "setDbAccessLevelInput");
  const input = asRecord(value, "setDbAccessLevelInput");
  assertAllowedKeys(input, "setDbAccessLevelInput", [
    "connectionId",
    "userName",
    "databaseName",
    "level",
    "applyToFutureTables",
  ]);
  asString(input.connectionId, "setDbAccessLevelInput.connectionId");
  asPgIdentifier(input.userName, "setDbAccessLevelInput.userName");
  asPgIdentifier(input.databaseName, "setDbAccessLevelInput.databaseName");
  asAccessLevel(input.level, "setDbAccessLevelInput.level");
  asBoolean(
    input.applyToFutureTables,
    "setDbAccessLevelInput.applyToFutureTables",
  );
  return value as SetDbAccessLevelInput;
}

export function validateTableRestrictionInput(
  value: unknown,
): TableRestrictionInput {
  assertSerializedSize(value, "tableRestrictionInput");
  const input = asRecord(value, "tableRestrictionInput");
  assertAllowedKeys(input, "tableRestrictionInput", [
    "connectionId",
    "userName",
    "databaseName",
    "tables",
  ]);
  asString(input.connectionId, "tableRestrictionInput.connectionId");
  asPgIdentifier(input.userName, "tableRestrictionInput.userName");
  asPgIdentifier(input.databaseName, "tableRestrictionInput.databaseName");
  if (!Array.isArray(input.tables) || input.tables.length > 1_000) {
    throw new TypeError(
      "tableRestrictionInput.tables must be an array of at most 1000 entries.",
    );
  }
  input.tables.forEach((table, index) => {
    const name = `tableRestrictionInput.tables[${index}]`;
    const entry = asRecord(table, name);
    assertAllowedKeys(entry, name, ["schema", "name", "level"]);
    asPgIdentifier(entry.schema, `${name}.schema`);
    asPgIdentifier(entry.name, `${name}.name`);
    asAccessLevel(entry.level, `${name}.level`);
  });
  return value as TableRestrictionInput;
}

export function validateCloneRoleInput(value: unknown): CloneRoleInput {
  assertSerializedSize(value, "cloneRoleInput");
  const input = asRecord(value, "cloneRoleInput");
  assertAllowedKeys(input, "cloneRoleInput", [
    "connectionId",
    "sourceName",
    "newName",
  ]);
  asString(input.connectionId, "cloneRoleInput.connectionId");
  asPgIdentifier(input.sourceName, "cloneRoleInput.sourceName");
  asPgIdentifier(input.newName, "cloneRoleInput.newName");
  return value as CloneRoleInput;
}

export function validateRenameRoleInput(value: unknown): RenameRoleInput {
  assertSerializedSize(value, "renameRoleInput");
  const input = asRecord(value, "renameRoleInput");
  assertAllowedKeys(input, "renameRoleInput", [
    "connectionId",
    "oldName",
    "newName",
  ]);
  asString(input.connectionId, "renameRoleInput.connectionId");
  asPgIdentifier(input.oldName, "renameRoleInput.oldName");
  asPgIdentifier(input.newName, "renameRoleInput.newName");
  return value as RenameRoleInput;
}

export function validateConnectionUserInput(value: unknown): {
  connectionId: string;
  user: string;
} {
  assertSerializedSize(value, "connectionUserInput");
  const record = asRecord(value, "connectionUserInput");
  assertAllowedKeys(record, "connectionUserInput", ["connectionId", "user"]);
  asString(record.connectionId, "connectionUserInput.connectionId");
  asPgIdentifier(record.user, "connectionUserInput.user");
  return value as { connectionId: string; user: string };
}

export function validateConnectionIdInput(value: unknown): {
  connectionId: string;
} {
  assertSerializedSize(value, "connectionIdInput");
  const record = asRecord(value, "connectionIdInput");
  assertAllowedKeys(record, "connectionIdInput", ["connectionId"]);
  asString(record.connectionId, "connectionIdInput.connectionId");
  return value as { connectionId: string };
}
