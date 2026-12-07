import { serialize } from "node:v8";

const MAX_IDENTIFIER_LENGTH = 256;
export const MAX_PATH_LENGTH = 4_096;
export const MAX_SQL_LENGTH = 1_000_000;
// Above the DSL's own 10,000-character limit so that limit reports a
// field-specific error instead of a generic validation failure.
export const MAX_QUERY_DSL_LENGTH = 100_000;

export type UnknownRecord = Record<string, unknown>;

export function assertAllowedKeys(
  record: UnknownRecord,
  name: string,
  allowedKeys: readonly string[],
): void {
  const allowed = new Set(allowedKeys);
  const unknownKey = Object.keys(record).find((key) => !allowed.has(key));
  if (unknownKey) {
    throw new TypeError(`${name}.${unknownKey} is not allowed.`);
  }
}

export function assertSerializedSize(
  value: unknown,
  name: string,
  maximumBytes = 2_000_000,
): void {
  try {
    if (serialize(value).byteLength > maximumBytes) {
      throw new TypeError(
        `${name} exceeds the ${maximumBytes}-byte payload limit.`,
      );
    }
  } catch (error) {
    if (error instanceof TypeError && error.message.includes("payload limit")) {
      throw error;
    }
    throw new TypeError(`${name} contains an unsupported value.`);
  }
}

export function asRecord(value: unknown, name: string): UnknownRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object.`);
  }

  return value as UnknownRecord;
}

export function asString(
  value: unknown,
  name: string,
  options: { maxLength?: number; allowEmpty?: boolean } = {},
): string {
  const { maxLength = MAX_IDENTIFIER_LENGTH, allowEmpty = false } = options;

  if (typeof value !== "string") {
    throw new TypeError(`${name} must be a string.`);
  }
  if (!allowEmpty && value.trim().length === 0) {
    throw new TypeError(`${name} must not be empty.`);
  }
  if (value.length > maxLength) {
    throw new TypeError(`${name} exceeds the ${maxLength}-character limit.`);
  }

  return value;
}

export function asOptionalString(
  value: unknown,
  name: string,
  options?: { maxLength?: number; allowEmpty?: boolean },
): string | undefined {
  return value === undefined ? undefined : asString(value, name, options);
}

export function asBoolean(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") {
    throw new TypeError(`${name} must be a boolean.`);
  }
  return value;
}

export function asOptionalBoolean(
  value: unknown,
  name: string,
): boolean | undefined {
  return value === undefined ? undefined : asBoolean(value, name);
}

export function asInteger(
  value: unknown,
  name: string,
  minimum: number,
  maximum: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    throw new TypeError(
      `${name} must be an integer between ${minimum} and ${maximum}.`,
    );
  }

  return value;
}

export function validateStringArray(
  value: unknown,
  name: string,
  maximumItems = 128,
): string[] {
  if (!Array.isArray(value) || value.length > maximumItems) {
    throw new TypeError(
      `${name} must be an array of at most ${maximumItems} strings.`,
    );
  }

  return value.map((item, index) => asString(item, `${name}[${index}]`));
}

export function validateTableIdentity(
  value: unknown,
  name: string,
  extraKeys: readonly string[] = [],
): UnknownRecord {
  const record = asRecord(value, name);
  assertAllowedKeys(record, name, [
    "connectionId",
    "schema",
    "table",
    ...extraKeys,
  ]);
  asString(record.connectionId, `${name}.connectionId`);
  asString(record.schema, `${name}.schema`);
  asString(record.table, `${name}.table`);
  return record;
}

/**
 * Shape check only: each field is a bounded string. The DSL itself is parsed
 * and bound later so its errors come back with field-specific ranges.
 */
const DATA_QUERY_FIELDS = [
  "filter",
  "projection",
  "sort",
  "skip",
  "limit",
] as const;

export function validateDataQueryInput(value: unknown, name: string): void {
  const query = asRecord(value, name);
  assertAllowedKeys(query, name, DATA_QUERY_FIELDS);
  for (const field of DATA_QUERY_FIELDS) {
    asString(query[field], `${name}.${field}`, {
      maxLength: MAX_QUERY_DSL_LENGTH,
      allowEmpty: true,
    });
  }
}

const MAX_PG_IDENTIFIER_BYTES = 63;

/**
 * Any PostgreSQL identifier (role, database, schema, table, trigger). Every
 * identifier is interpolated through `quoteIdent`, so arbitrary text is safe;
 * only the server's own limits apply: non-empty, no NUL, at most 63 bytes.
 */
export function asPgIdentifier(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${name} must be a non-empty string.`);
  }
  if (value.includes("\0")) {
    throw new TypeError(`${name} must not contain NUL characters.`);
  }
  if (Buffer.byteLength(value, "utf8") > MAX_PG_IDENTIFIER_BYTES) {
    throw new TypeError(
      `${name} exceeds the ${MAX_PG_IDENTIFIER_BYTES}-byte PostgreSQL identifier limit.`,
    );
  }
  return value;
}

export function asRunId(value: unknown, name: string): string {
  if (
    typeof value !== "string" ||
    value.length < 8 ||
    value.length > 128 ||
    !/^[a-zA-Z0-9_-]+$/.test(value)
  ) {
    throw new TypeError(`${name} must be a run identifier.`);
  }
  return value;
}
