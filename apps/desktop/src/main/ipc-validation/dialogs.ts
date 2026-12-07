import type { ConnectionFileDialogOptions } from "../../shared/types/connection";
import type {
  OpenDialogOptions,
  SaveDialogOptions,
} from "../../shared/types/table-data";
import {
  MAX_PATH_LENGTH,
  asOptionalString,
  asRecord,
  asString,
  assertAllowedKeys,
  validateStringArray,
} from "./primitives";

function validateDialogFilters(value: unknown, name: string): void {
  if (value === undefined) {
    return;
  }
  if (!Array.isArray(value) || value.length > 20) {
    throw new TypeError(`${name} must contain at most 20 filters.`);
  }

  value.forEach((filter, index) => {
    const record = asRecord(filter, `${name}[${index}]`);
    assertAllowedKeys(record, `${name}[${index}]`, ["name", "extensions"]);
    asString(record.name, `${name}[${index}].name`);
    validateStringArray(record.extensions, `${name}[${index}].extensions`, 20);
  });
}

export function validateOpenDialogOptions(
  value: unknown,
): ConnectionFileDialogOptions {
  const options = asRecord(value, "openDialogOptions");
  assertAllowedKeys(options, "openDialogOptions", [
    "title",
    "defaultPath",
    "filters",
  ]);
  asString(options.title, "openDialogOptions.title");
  asOptionalString(options.defaultPath, "openDialogOptions.defaultPath", {
    maxLength: MAX_PATH_LENGTH,
    allowEmpty: true,
  });
  validateDialogFilters(options.filters, "openDialogOptions.filters");
  return value as ConnectionFileDialogOptions;
}

export function validateSaveDialogOptions(value: unknown): SaveDialogOptions {
  const options = asRecord(value, "saveDialogOptions");
  assertAllowedKeys(options, "saveDialogOptions", [
    "purpose",
    "title",
    "defaultPath",
    "filters",
  ]);
  if (options.purpose !== "export" && options.purpose !== "sql-dump") {
    throw new TypeError("saveDialogOptions.purpose is invalid.");
  }
  asOptionalString(options.title, "saveDialogOptions.title");
  asOptionalString(options.defaultPath, "saveDialogOptions.defaultPath", {
    maxLength: MAX_PATH_LENGTH,
    allowEmpty: true,
  });
  validateDialogFilters(options.filters, "saveDialogOptions.filters");
  return value as SaveDialogOptions;
}

export function validateImportOpenDialogOptions(
  value: unknown,
): OpenDialogOptions {
  const options = asRecord(value, "openDialogOptions");
  assertAllowedKeys(options, "openDialogOptions", [
    "purpose",
    "title",
    "defaultPath",
    "filters",
  ]);
  if (options.purpose !== "import") {
    throw new TypeError("openDialogOptions.purpose is invalid.");
  }
  asOptionalString(options.title, "openDialogOptions.title");
  asOptionalString(options.defaultPath, "openDialogOptions.defaultPath", {
    maxLength: MAX_PATH_LENGTH,
    allowEmpty: true,
  });
  validateDialogFilters(options.filters, "openDialogOptions.filters");
  return value as OpenDialogOptions;
}
