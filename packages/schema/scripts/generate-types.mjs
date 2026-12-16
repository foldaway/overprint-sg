import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCHEMA_PATH = fileURLToPath(
  new URL("../record.schema.json", import.meta.url),
);
const OUTPUT_PATH = fileURLToPath(new URL("../src/index.ts", import.meta.url));

function mapPrimitiveType(jsonType) {
  switch (jsonType) {
    case "string":
      return "string";
    case "integer":
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    default:
      throw new Error(
        `Unsupported JSON Schema primitive type: ${String(jsonType)}`,
      );
  }
}

function renderPropertyType(propSchema) {
  if (!propSchema || typeof propSchema !== "object") {
    throw new Error("Invalid property schema");
  }

  if (Object.hasOwn(propSchema, "const")) {
    return JSON.stringify(propSchema.const);
  }

  if (Array.isArray(propSchema.enum)) {
    return propSchema.enum.map((value) => JSON.stringify(value)).join(" | ");
  }

  if (Array.isArray(propSchema.type)) {
    return propSchema.type
      .map((typeName) => mapPrimitiveType(typeName))
      .join(" | ");
  }

  if (propSchema.type === "array") {
    if (!propSchema.items) {
      return "unknown[]";
    }
    const itemType = renderPropertyType(propSchema.items);
    return itemType.includes(" | ") ? `(${itemType})[]` : `${itemType}[]`;
  }

  if (typeof propSchema.type === "string") {
    return mapPrimitiveType(propSchema.type);
  }

  throw new Error(`Unsupported property schema: ${JSON.stringify(propSchema)}`);
}

function renderConstTuple(name, values) {
  const items = values.map((value) => `  ${JSON.stringify(value)},`).join("\n");
  return `export const ${name} = [\n${items}\n] as const;`;
}

export function renderTypes(schema) {
  if (
    !schema ||
    typeof schema !== "object" ||
    schema.type !== "object" ||
    !schema.properties
  ) {
    throw new Error("Expected a root object JSON Schema with properties");
  }

  const { properties } = schema;
  const requiredFields = new Set(
    Array.isArray(schema.required) ? schema.required : [],
  );

  if (
    !Array.isArray(properties.source?.enum) ||
    properties.source.enum.length === 0
  ) {
    throw new Error("Expected properties.source.enum to be a non-empty array");
  }
  if (
    !Array.isArray(properties.format?.enum) ||
    properties.format.enum.length === 0
  ) {
    throw new Error("Expected properties.format.enum to be a non-empty array");
  }
  if (typeof properties.schema_version?.const !== "number") {
    throw new Error("Expected properties.schema_version.const to be a number");
  }

  const fieldLines = Object.entries(properties).map(([name, propSchema]) => {
    const optionalMark = requiredFields.has(name) ? "" : "?";
    let tsType;
    if (name === "source") {
      tsType = "NewsSource";
    } else if (name === "format") {
      tsType = "NewsFormat";
    } else {
      tsType = renderPropertyType(propSchema);
    }
    return `  ${name}${optionalMark}: ${tsType};`;
  });

  return [
    "// AUTO-GENERATED FILE — DO NOT EDIT DIRECTLY.",
    "// Run `pnpm --filter @overprint/schema generate` to regenerate from record.schema.json.",
    "",
    renderConstTuple("NEWS_SOURCES", properties.source.enum),
    "",
    "export type NewsSource = (typeof NEWS_SOURCES)[number];",
    "",
    renderConstTuple("NEWS_FORMATS", properties.format.enum),
    "",
    "export type NewsFormat = (typeof NEWS_FORMATS)[number];",
    "",
    `export const RECORD_SCHEMA_VERSION = ${JSON.stringify(properties.schema_version.const)} as const;`,
    "",
    "export interface NewsRecord {",
    ...fieldLines,
    "}",
    "",
  ].join("\n");
}

export function generateTypes({
  schemaPath = SCHEMA_PATH,
  outputPath = OUTPUT_PATH,
} = {}) {
  const rawSchema = readFileSync(schemaPath, "utf8");
  const schema = JSON.parse(rawSchema);
  const content = renderTypes(schema);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, content, "utf8");
  return content;
}

const isMain =
  process.argv[1] !== undefined &&
  realpathSync(process.argv[1]) ===
    realpathSync(fileURLToPath(import.meta.url));

if (isMain) {
  generateTypes();
}
