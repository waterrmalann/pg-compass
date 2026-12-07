import type { SetTriggerEnabledInput } from "../../shared/types/roles";
import type { ToggleTriggerParams } from "../../shared/types/table-data";
import {
  asBoolean,
  asPgIdentifier,
  asRecord,
  asString,
  assertAllowedKeys,
  assertSerializedSize,
  validateTableIdentity,
} from "./primitives";

export function validateToggleTriggerParams(
  value: unknown,
): ToggleTriggerParams {
  const params = validateTableIdentity(value, "toggleTrigger", [
    "trigger",
    "enabled",
  ]);
  asString(params.trigger, "toggleTrigger.trigger");
  asBoolean(params.enabled, "toggleTrigger.enabled");
  return value as ToggleTriggerParams;
}

export function validateSetTriggerEnabledInput(
  value: unknown,
): SetTriggerEnabledInput {
  assertSerializedSize(value, "setTriggerEnabledInput");
  const input = asRecord(value, "setTriggerEnabledInput");
  assertAllowedKeys(input, "setTriggerEnabledInput", [
    "connectionId",
    "databaseName",
    "schemaName",
    "tableName",
    "triggerName",
    "enabled",
  ]);
  asString(input.connectionId, "setTriggerEnabledInput.connectionId");
  asPgIdentifier(input.databaseName, "setTriggerEnabledInput.databaseName");
  asPgIdentifier(input.schemaName, "setTriggerEnabledInput.schemaName");
  asPgIdentifier(input.tableName, "setTriggerEnabledInput.tableName");
  asPgIdentifier(input.triggerName, "setTriggerEnabledInput.triggerName");
  asBoolean(input.enabled, "setTriggerEnabledInput.enabled");
  return value as SetTriggerEnabledInput;
}

export function validateTriggerListInput(value: unknown): {
  connectionId: string;
  databaseName: string;
} {
  assertSerializedSize(value, "triggerListInput");
  const record = asRecord(value, "triggerListInput");
  assertAllowedKeys(record, "triggerListInput", [
    "connectionId",
    "databaseName",
  ]);
  asString(record.connectionId, "triggerListInput.connectionId");
  asPgIdentifier(record.databaseName, "triggerListInput.databaseName");
  return value as { connectionId: string; databaseName: string };
}
