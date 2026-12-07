import type {
  BackupCancelInput,
  BackupCreateInput,
  BackupDeleteInput,
  BackupEndpoint,
  BackupInspectInput,
  BackupListDatabasesInput,
  BackupRestoreInput,
} from "../../shared/types/backup";
import {
  MAX_PATH_LENGTH,
  asOptionalBoolean,
  asPgIdentifier,
  asRecord,
  asRunId,
  asString,
  assertAllowedKeys,
  assertSerializedSize,
} from "./primitives";

function asBackupEndpoint(value: unknown, name: string): BackupEndpoint {
  const record = asRecord(value, name);
  assertAllowedKeys(record, name, ["connectionId", "database"]);
  asString(record.connectionId, `${name}.connectionId`);
  asPgIdentifier(record.database, `${name}.database`);
  return value as BackupEndpoint;
}

export function validateBackupListDatabasesInput(
  value: unknown,
): BackupListDatabasesInput {
  assertSerializedSize(value, "backupListDatabasesInput");
  const record = asRecord(value, "backupListDatabasesInput");
  assertAllowedKeys(record, "backupListDatabasesInput", ["connectionId"]);
  asString(record.connectionId, "backupListDatabasesInput.connectionId");
  return value as BackupListDatabasesInput;
}

export function validateBackupCancelInput(value: unknown): BackupCancelInput {
  assertSerializedSize(value, "backupCancelInput");
  const record = asRecord(value, "backupCancelInput");
  assertAllowedKeys(record, "backupCancelInput", ["runId"]);
  asRunId(record.runId, "backupCancelInput.runId");
  return value as BackupCancelInput;
}

export function validateBackupCreateInput(value: unknown): BackupCreateInput {
  assertSerializedSize(value, "backupCreateInput");
  const record = asRecord(value, "backupCreateInput");
  assertAllowedKeys(record, "backupCreateInput", ["runId", "source"]);
  asRunId(record.runId, "backupCreateInput.runId");
  asBackupEndpoint(record.source, "backupCreateInput.source");
  return value as BackupCreateInput;
}

export function validateBackupDeleteInput(value: unknown): BackupDeleteInput {
  assertSerializedSize(value, "backupDeleteInput");
  const record = asRecord(value, "backupDeleteInput");
  assertAllowedKeys(record, "backupDeleteInput", ["path"]);
  asString(record.path, "backupDeleteInput.path", {
    maxLength: MAX_PATH_LENGTH,
  });
  return value as BackupDeleteInput;
}

export function validateBackupInspectInput(value: unknown): BackupInspectInput {
  assertSerializedSize(value, "backupInspectInput");
  const record = asRecord(value, "backupInspectInput");
  assertAllowedKeys(record, "backupInspectInput", ["path"]);
  asString(record.path, "backupInspectInput.path", {
    maxLength: MAX_PATH_LENGTH,
  });
  return value as BackupInspectInput;
}

export function validateBackupRestoreInput(value: unknown): BackupRestoreInput {
  assertSerializedSize(value, "backupRestoreInput");
  const record = asRecord(value, "backupRestoreInput");
  assertAllowedKeys(record, "backupRestoreInput", [
    "runId",
    "target",
    "backupPath",
    "backupTarget",
    "confirmProduction",
  ]);
  asRunId(record.runId, "backupRestoreInput.runId");
  asBackupEndpoint(record.target, "backupRestoreInput.target");
  asString(record.backupPath, "backupRestoreInput.backupPath", {
    maxLength: MAX_PATH_LENGTH,
  });
  asOptionalBoolean(record.backupTarget, "backupRestoreInput.backupTarget");
  asOptionalBoolean(
    record.confirmProduction,
    "backupRestoreInput.confirmProduction",
  );
  return value as BackupRestoreInput;
}
