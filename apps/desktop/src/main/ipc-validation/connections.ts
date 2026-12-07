import type {
  ConnectionInput,
  SchemaTreeOptions,
} from "../../shared/types/connection";
import type { SchemaDiagramParams } from "../../shared/types/schema-diagram";
import {
  MAX_PATH_LENGTH,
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

export function validateConnectionId(value: unknown): string {
  return asString(value, "connectionId");
}

export function validateConnectionInput(value: unknown): ConnectionInput {
  assertSerializedSize(value, "connection");
  const input = asRecord(value, "connection");
  assertAllowedKeys(input, "connection", [
    "label",
    "color",
    "favourite",
    "mode",
    "uri",
    "fields",
    "ssl",
    "ssh",
  ]);
  asString(input.label, "connection.label");
  asOptionalString(input.color, "connection.color", { maxLength: 32 });
  asBoolean(input.favourite, "connection.favourite");

  if (input.mode !== "uri" && input.mode !== "fields") {
    throw new TypeError("connection.mode must be either uri or fields.");
  }

  if (input.mode === "uri") {
    asString(input.uri, "connection.uri", { maxLength: 8_192 });
    if (input.fields !== undefined) {
      throw new TypeError(
        "connection.fields is not allowed when connection.mode is uri.",
      );
    }
  } else {
    if (input.uri !== undefined) {
      throw new TypeError(
        "connection.uri is not allowed when connection.mode is fields.",
      );
    }
    const fields = asRecord(input.fields, "connection.fields");
    assertAllowedKeys(fields, "connection.fields", [
      "host",
      "port",
      "database",
      "user",
      "password",
    ]);
    asString(fields.host, "connection.fields.host");
    asInteger(fields.port, "connection.fields.port", 1, 65_535);
    asString(fields.database, "connection.fields.database");
    asString(fields.user, "connection.fields.user");
    asString(fields.password, "connection.fields.password", {
      maxLength: 8_192,
      allowEmpty: true,
    });
  }

  if (input.ssl !== undefined) {
    const ssl = asRecord(input.ssl, "connection.ssl");
    assertAllowedKeys(ssl, "connection.ssl", [
      "enabled",
      "rejectUnauthorized",
      "caSource",
      "ca",
      "cert",
      "key",
    ]);
    asBoolean(ssl.enabled, "connection.ssl.enabled");
    asOptionalBoolean(
      ssl.rejectUnauthorized,
      "connection.ssl.rejectUnauthorized",
    );
    if (
      ssl.caSource !== undefined &&
      ssl.caSource !== "file" &&
      ssl.caSource !== "inline"
    ) {
      throw new TypeError("connection.ssl.caSource is invalid.");
    }
    asOptionalString(ssl.ca, "connection.ssl.ca", {
      maxLength: 1_000_000,
      allowEmpty: true,
    });
    asOptionalString(ssl.cert, "connection.ssl.cert", {
      maxLength: MAX_PATH_LENGTH,
      allowEmpty: true,
    });
    asOptionalString(ssl.key, "connection.ssl.key", {
      maxLength: MAX_PATH_LENGTH,
      allowEmpty: true,
    });
  }

  if (input.ssh !== undefined) {
    const ssh = asRecord(input.ssh, "connection.ssh");
    assertAllowedKeys(ssh, "connection.ssh", [
      "enabled",
      "host",
      "port",
      "user",
      "authMethod",
      "password",
      "privateKeyPath",
      "passphrase",
    ]);
    asBoolean(ssh.enabled, "connection.ssh.enabled");
    asString(ssh.host, "connection.ssh.host");
    asInteger(ssh.port, "connection.ssh.port", 1, 65_535);
    asString(ssh.user, "connection.ssh.user");
    if (ssh.authMethod !== "password" && ssh.authMethod !== "privateKey") {
      throw new TypeError("connection.ssh.authMethod is invalid.");
    }
    asOptionalString(ssh.password, "connection.ssh.password", {
      maxLength: 8_192,
      allowEmpty: true,
    });
    asOptionalString(ssh.privateKeyPath, "connection.ssh.privateKeyPath", {
      maxLength: MAX_PATH_LENGTH,
      allowEmpty: true,
    });
    asOptionalString(ssh.passphrase, "connection.ssh.passphrase", {
      maxLength: 8_192,
      allowEmpty: true,
    });
  }

  return value as ConnectionInput;
}

export function validateSchemaTreeOptions(
  value: unknown,
): SchemaTreeOptions | undefined {
  if (value === undefined) {
    return undefined;
  }

  const options = asRecord(value, "schemaTreeOptions");
  assertAllowedKeys(options, "schemaTreeOptions", ["includeInternalSchemas"]);
  asOptionalBoolean(
    options.includeInternalSchemas,
    "schemaTreeOptions.includeInternalSchemas",
  );
  return value as SchemaTreeOptions;
}

/** Multi-tenant databases can have thousands of schemas. */
const MAX_DIAGRAM_SCHEMAS = 10_000;

export function validateSchemaDiagramParams(
  value: unknown,
): SchemaDiagramParams {
  assertSerializedSize(value, "schemaDiagram");
  const params = asRecord(value, "schemaDiagram");
  assertAllowedKeys(params, "schemaDiagram", ["connectionId", "schemas"]);
  asString(params.connectionId, "schemaDiagram.connectionId");
  if (
    !Array.isArray(params.schemas) ||
    params.schemas.length > MAX_DIAGRAM_SCHEMAS
  ) {
    throw new TypeError(
      `schemaDiagram.schemas must be an array of at most ${MAX_DIAGRAM_SCHEMAS} schema names.`,
    );
  }
  params.schemas.forEach((schema, index) =>
    asPgIdentifier(schema, `schemaDiagram.schemas[${index}]`),
  );
  return value as SchemaDiagramParams;
}
