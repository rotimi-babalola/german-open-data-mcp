import type { ParserOptions } from "prettier";
import { parsers } from "prettier/plugins/yaml";

export type YamlScalar = string | number | boolean | null;
export type YamlValue = YamlScalar | YamlValue[] | YamlObject;
export interface YamlObject {
  [key: string]: YamlValue;
}

interface YamlAstNode {
  type: string;
  value?: string;
  children?: YamlAstNode[];
}

const SCALAR_TYPES = new Set([
  "plain",
  "quoteSingle",
  "quoteDouble",
  "blockLiteral",
  "blockFolded",
]);

function parsePlainScalar(raw: string): YamlScalar {
  if (raw === "" || raw === "null" || raw === "Null" || raw === "NULL" || raw === "~") return null;
  if (raw === "true" || raw === "True" || raw === "TRUE") return true;
  if (raw === "false" || raw === "False" || raw === "FALSE") return false;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(raw)) return Number(raw);
  return raw;
}

function toMapping(items: YamlAstNode[]): YamlObject {
  const obj: YamlObject = {};
  for (const item of items) {
    const keyNode = item.children?.find((child) => child.type === "mappingKey")?.children?.[0];
    if (!keyNode || !SCALAR_TYPES.has(keyNode.type)) {
      throw new Error("Invalid YAML: mapping key must be a non-empty scalar");
    }
    const key = keyNode.value ?? "";
    if (Object.hasOwn(obj, key)) {
      throw new Error(`Invalid YAML: duplicate key "${key}"`);
    }
    const valueNode = item.children?.find((child) => child.type === "mappingValue")?.children?.[0];
    Object.defineProperty(obj, key, {
      value: valueNode ? toValue(valueNode) : null,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return obj;
}

function toValue(node: YamlAstNode): YamlValue {
  switch (node.type) {
    case "mapping":
    case "flowMapping":
      return toMapping(node.children ?? []);
    case "sequence":
    case "flowSequence":
      return (node.children ?? []).map((item) => {
        if (item.type === "flowMappingItem") return toMapping([item]);
        const child = item.children?.[0];
        return child ? toValue(child) : null;
      });
    case "plain":
      return parsePlainScalar(node.value ?? "");
    case "quoteSingle":
    case "quoteDouble":
    case "blockLiteral":
    case "blockFolded":
      return node.value ?? "";
    default:
      throw new Error(`Unsupported YAML node type "${node.type}"`);
  }
}

export function parseWorkflowYaml(source: string): YamlObject {
  const root = parsers.yaml.parse(source, {} as ParserOptions) as YamlAstNode;
  if (root.type !== "root") {
    throw new Error("Unexpected YAML AST root");
  }
  const docs = (root.children ?? []).filter((child) => child.type === "document");
  if (docs.length === 0) return {};
  if (docs.length > 1) {
    throw new Error("Expected a single YAML document for GitHub Actions workflow");
  }
  const body = docs[0]?.children?.find((child) => child.type === "documentBody");
  const top = body?.children?.[0];
  if (!top) return {};
  if (top.type !== "mapping" && top.type !== "flowMapping") {
    throw new Error("Expected top-level YAML mapping for GitHub Actions workflow");
  }
  return toMapping(top.children ?? []);
}
