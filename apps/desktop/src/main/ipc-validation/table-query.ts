import type {
  CancelQueryParams,
  ExecuteQueryParams,
  GetJsonKeysParams,
  GetRowsParams,
  PreviewQuerySqlParams,
  SearchForeignKeyParams,
  TableMetaParams,
} from "../../shared/types/table-data";
import {
  MAX_QUERY_DSL_LENGTH,
  MAX_SQL_LENGTH,
  asInteger,
  asRecord,
  asString,
  assertAllowedKeys,
  validateDataQueryInput,
  validateTableIdentity,
} from "./primitives";

export function validateTableMetaParams(value: unknown): TableMetaParams {
  validateTableIdentity(value, "table");
  return value as TableMetaParams;
}

/** Mirrors the DSL's path limits: 16 segments, int4 indexes. */
const MAX_JSON_PATH_SEGMENTS = 16;
const MAX_JSON_PATH_INDEX = 2_147_483_647;

export function validateGetJsonKeysParams(value: unknown): GetJsonKeysParams {
  const params = validateTableIdentity(value, "getJsonKeys", [
    "column",
    "path",
  ]);
  asString(params.column, "getJsonKeys.column");
  if (
    !Array.isArray(params.path) ||
    params.path.length > MAX_JSON_PATH_SEGMENTS
  ) {
    throw new TypeError(
      `getJsonKeys.path must be an array of at most ${MAX_JSON_PATH_SEGMENTS} segments.`,
    );
  }
  params.path.forEach((item: unknown, index: number) => {
    const name = `getJsonKeys.path[${index}]`;
    const segment = asRecord(item, name);
    assertAllowedKeys(segment, name, ["kind", "value"]);
    if (segment.kind === "key") {
      asString(segment.value, `${name}.value`, {
        maxLength: MAX_QUERY_DSL_LENGTH,
        allowEmpty: true,
      });
      return;
    }
    if (segment.kind === "index") {
      asInteger(segment.value, `${name}.value`, 0, MAX_JSON_PATH_INDEX);
      return;
    }
    throw new TypeError(`${name}.kind must be "key" or "index".`);
  });
  return value as GetJsonKeysParams;
}

export function validateGetRowsParams(value: unknown): GetRowsParams {
  const params = validateTableIdentity(value, "getRows", [
    "page",
    "pageSize",
    "query",
  ]);
  asInteger(params.page, "getRows.page", 1, 1_000_000);
  asInteger(params.pageSize, "getRows.pageSize", 1, 100);
  validateDataQueryInput(params.query, "getRows.query");
  return value as GetRowsParams;
}

export function validatePreviewQuerySqlParams(
  value: unknown,
): PreviewQuerySqlParams {
  const params = validateTableIdentity(value, "previewQuerySql", ["query"]);
  validateDataQueryInput(params.query, "previewQuerySql.query");
  return value as PreviewQuerySqlParams;
}

export function validateExecuteQueryParams(value: unknown): ExecuteQueryParams {
  const params = asRecord(value, "executeQuery");
  assertAllowedKeys(params, "executeQuery", [
    "connectionId",
    "queryId",
    "sql",
    "page",
    "pageSize",
  ]);
  asString(params.connectionId, "executeQuery.connectionId");
  asString(params.queryId, "executeQuery.queryId", { maxLength: 128 });
  asString(params.sql, "executeQuery.sql", { maxLength: MAX_SQL_LENGTH });
  asInteger(params.page, "executeQuery.page", 1, 1_000_000);
  asInteger(params.pageSize, "executeQuery.pageSize", 1, 100);
  return value as ExecuteQueryParams;
}

export function validateCancelQueryParams(value: unknown): CancelQueryParams {
  const params = asRecord(value, "cancelQuery");
  assertAllowedKeys(params, "cancelQuery", ["connectionId", "queryId"]);
  asString(params.connectionId, "cancelQuery.connectionId");
  asString(params.queryId, "cancelQuery.queryId", { maxLength: 128 });
  return value as CancelQueryParams;
}

export function validateSearchForeignKeyParams(
  value: unknown,
): SearchForeignKeyParams {
  const params = validateTableIdentity(value, "searchForeignKey", [
    "valueColumn",
    "labelColumn",
    "query",
    "limit",
  ]);
  asString(params.valueColumn, "searchForeignKey.valueColumn");
  if (params.labelColumn !== null) {
    asString(params.labelColumn, "searchForeignKey.labelColumn");
  }
  asString(params.query, "searchForeignKey.query", {
    maxLength: 1_000,
    allowEmpty: true,
  });
  asInteger(params.limit, "searchForeignKey.limit", 1, 200);
  return value as SearchForeignKeyParams;
}
