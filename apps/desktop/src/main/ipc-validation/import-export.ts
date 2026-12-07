import type {
  ExportDataParams,
  ImportDataParams,
  SqlDumpParams,
} from "../../shared/types/table-data";
import {
  MAX_PATH_LENGTH,
  MAX_SQL_LENGTH,
  asOptionalString,
  asRecord,
  asString,
  assertAllowedKeys,
  validateDataQueryInput,
  validateTableIdentity,
} from "./primitives";

export function validateExportDataParams(value: unknown): ExportDataParams {
  const params = asRecord(value, "exportData");
  assertAllowedKeys(params, "exportData", [
    "connectionId",
    "format",
    "filePath",
    "schema",
    "table",
    "sql",
    "query",
  ]);
  asString(params.connectionId, "exportData.connectionId");
  asString(params.filePath, "exportData.filePath", {
    maxLength: MAX_PATH_LENGTH,
  });
  if (params.format !== "csv" && params.format !== "json") {
    throw new TypeError("exportData.format must be csv or json.");
  }

  const schema = asOptionalString(params.schema, "exportData.schema");
  const table = asOptionalString(params.table, "exportData.table");
  const sql = asOptionalString(params.sql, "exportData.sql", {
    maxLength: MAX_SQL_LENGTH,
  });
  const hasSql = sql !== undefined;
  const hasSchema = schema !== undefined;
  const hasTable = table !== undefined;
  const hasInvalidSource = hasSql
    ? hasSchema || hasTable
    : !hasSchema || !hasTable;
  if (hasInvalidSource) {
    throw new TypeError(
      "exportData must provide either sql or both schema and table.",
    );
  }
  if (params.query !== undefined) {
    if (hasSql) {
      throw new TypeError("exportData.query cannot be combined with sql.");
    }
    validateDataQueryInput(params.query, "exportData.query");
  }

  return value as ExportDataParams;
}

export function validateSqlDumpParams(value: unknown): SqlDumpParams {
  const params = validateTableIdentity(value, "sqlDump", ["filePath"]);
  asString(params.filePath, "sqlDump.filePath", {
    maxLength: MAX_PATH_LENGTH,
  });
  return value as SqlDumpParams;
}

export function validateImportDataParams(value: unknown): ImportDataParams {
  const params = validateTableIdentity(value, "importData", [
    "filePath",
    "format",
    "operationId",
  ]);
  asString(params.filePath, "importData.filePath", {
    maxLength: MAX_PATH_LENGTH,
  });
  if (params.format !== "csv" && params.format !== "json") {
    throw new TypeError("importData.format must be csv or json.");
  }
  asString(params.operationId, "importData.operationId", { maxLength: 100 });
  return value as ImportDataParams;
}
