export type YamlScalar = string | number | boolean | null;
export type YamlValue = YamlScalar | YamlValue[] | YamlObject;
export interface YamlObject {
  [key: string]: YamlValue;
}

interface SourceLine {
  lineNumber: number;
  indent: number;
  hasLeadingTab: boolean;
  trimmed: string;
}

const isSeqLine = (trimmed: string): boolean => trimmed === "-" || trimmed.startsWith("- ");
const isQuote = (ch: string | undefined): boolean => ch === '"' || ch === "'";
const fail = (lineNumber: number, message: string): never => {
  throw new Error(`Invalid YAML on line ${String(lineNumber)}: ${message}`);
};

function findQuotedEnd(text: string, start: number, lineNumber: number): number {
  const quote = text[start];
  for (let i = start + 1; i < text.length; i += 1) {
    if (quote === '"' && text[i] === "\\") i += 1;
    else if (quote === "'" && text[i] === "'" && text[i + 1] === "'") i += 1;
    else if (text[i] === quote) return i;
  }
  return fail(lineNumber, "unclosed quote");
}

function assertOnlyComment(rest: string, lineNumber: number): void {
  const trimmed = rest.trim();
  if (trimmed !== "" && !trimmed.startsWith("#")) fail(lineNumber, "unexpected trailing content");
}

function unquote(raw: string, lineNumber: number): string {
  if (raw[0] === "'") return raw.slice(1, -1).replaceAll("''", "'");
  try {
    return JSON.parse(raw) as string;
  } catch {
    return fail(lineNumber, "invalid double-quoted string");
  }
}

function stripComment(raw: string, lineNumber: number): string {
  const s = raw.trimStart();
  if (isQuote(s[0])) {
    const end = findQuotedEnd(s, 0, lineNumber);
    assertOnlyComment(s.slice(end + 1), lineNumber);
    return s.slice(0, end + 1);
  }
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === "#" && (i === 0 || /\s/.test(s[i - 1] ?? ""))) return s.slice(0, i).trimEnd();
  }
  return s.trimEnd();
}

function findMappingColon(text: string, lineNumber: number): number {
  if (text.startsWith("[") || text.startsWith("{")) return -1;
  if (isQuote(text[0])) {
    const end = findQuotedEnd(text, 0, lineNumber);
    const rest = text.slice(end + 1);
    return /^ *:(?:$|\s)/.test(rest) ? end + 1 + rest.indexOf(":") : -1;
  }
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === ":" && (i === text.length - 1 || /\s/.test(text[i + 1] ?? ""))) return i;
  }
  return -1;
}

function parseScalar(value: string, lineNumber: number): YamlScalar {
  if (value === "" || value === "null" || value === "~") return null;
  if (isQuote(value[0])) return unquote(value, lineNumber);
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return Number(value);
  return value;
}

function parseFlowSequence(raw: string, lineNumber: number): YamlValue[] {
  const items: string[] = [];
  let depth = 0;
  let start = 1;
  let atTokenStart = true;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i] ?? "";
    if (atTokenStart && isQuote(ch)) {
      i = findQuotedEnd(raw, i, lineNumber);
      atTokenStart = false;
      continue;
    }
    if (ch === "[") {
      depth += 1;
      atTokenStart = true;
    } else if (ch === "]") {
      depth -= 1;
      atTokenStart = false;
      if (depth === 0) {
        assertOnlyComment(raw.slice(i + 1), lineNumber);
        const tail = raw.slice(start, i).trim();
        if (tail !== "") items.push(tail);
        return items.map((item) => parseInline(item, lineNumber));
      }
    } else if (ch === "," && depth === 1) {
      const segment = raw.slice(start, i).trim();
      if (segment === "") fail(lineNumber, "empty item in flow sequence");
      items.push(segment);
      start = i + 1;
      atTokenStart = true;
    } else if (!/\s/.test(ch)) {
      atTokenStart = false;
    }
  }
  return fail(lineNumber, "unclosed '[' in flow sequence");
}

function parseInline(raw: string, lineNumber: number): YamlValue {
  const s = raw.trimStart();
  if (s.startsWith("[")) return parseFlowSequence(s, lineNumber);
  if (s.startsWith("{")) fail(lineNumber, "unsupported flow mapping");
  return parseScalar(stripComment(s, lineNumber), lineNumber);
}

function parseBlockScalar(
  rawLines: string[],
  startIndex: number,
  parentIndent: number,
  stripTrailingNewline: boolean,
): { value: string; nextIndex: number } {
  const out: string[] = [];
  let blockIndent: number | null = null;
  let i = startIndex;

  for (; i < rawLines.length; i += 1) {
    const line = rawLines[i] ?? "";
    const spaces = line.match(/^ */)?.[0].length ?? 0;
    if (line[spaces] === "\t" && (blockIndent === null || spaces < blockIndent)) {
      fail(i + 1, "tabs are not allowed in block scalar indentation");
    }
    if (line.trim() === "") {
      out.push("");
      continue;
    }
    if (spaces <= parentIndent) break;
    if (blockIndent === null) blockIndent = spaces;
    else if (spaces < blockIndent) {
      fail(i + 1, `block scalar indentation must be at least ${String(blockIndent)} spaces`);
    }
    out.push(line.slice(blockIndent));
  }

  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  if (out.length === 0) return { value: "", nextIndex: i };
  const text = out.join("\n");
  return { value: stripTrailingNewline ? text : `${text}\n`, nextIndex: i };
}

export function parseWorkflowYaml(source: string): YamlObject {
  const rawLines = source.replace(/\r\n/g, "\n").split("\n");
  const lines: SourceLine[] = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i] ?? "";
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const leading = raw.match(/^[ \t]*/)?.[0] ?? "";
    lines.push({
      lineNumber: i + 1,
      indent: leading.length,
      hasLeadingTab: leading.includes("\t"),
      trimmed,
    });
  }

  let pos = 0;
  const parseKey = (rawKey: string, lineNumber: number): string => {
    const key = rawKey.trim();
    if (key === "") fail(lineNumber, "empty mapping key");
    return isQuote(key[0]) ? unquote(key, lineNumber) : key;
  };
  const parseBlock = (expectedIndent: number): YamlValue => {
    const cur = lines[pos];
    if (!cur) return null;
    if (cur.hasLeadingTab) fail(cur.lineNumber, "tabs are not allowed for indentation");
    return isSeqLine(cur.trimmed) ? parseSequence(expectedIndent) : parseMapping(expectedIndent);
  };
  const parseValue = (afterColon: string, parentIndent: number, lineNumber: number): YamlValue => {
    const trimmed = afterColon.trimStart();
    if (trimmed.startsWith("[")) return parseFlowSequence(trimmed, lineNumber);
    if (trimmed.startsWith("{")) fail(lineNumber, "unsupported flow mapping");
    const cleaned = stripComment(trimmed, lineNumber);
    if (cleaned === "|" || cleaned === "|-") {
      const block = parseBlockScalar(rawLines, lineNumber, parentIndent, cleaned === "|-");
      while (pos < lines.length && (lines[pos]?.lineNumber ?? 0) - 1 < block.nextIndex) pos += 1;
      return block.value;
    }
    if (/^[|>]/.test(cleaned)) fail(lineNumber, `unsupported block scalar "${cleaned}"`);
    if (cleaned !== "") return parseScalar(cleaned, lineNumber);

    const next = lines[pos];
    if (next && next.indent > parentIndent) return parseBlock(next.indent);
    if (next && next.indent === parentIndent && isSeqLine(next.trimmed)) {
      return parseSequence(next.indent);
    }
    return null;
  };
  const parseMapping = (expectedIndent: number, obj: YamlObject = {}): YamlObject => {
    while (pos < lines.length) {
      const line = lines[pos];
      if (!line || line.indent < expectedIndent) break;
      if (line.hasLeadingTab) fail(line.lineNumber, "tabs are not allowed for indentation");
      if (line.indent > expectedIndent) fail(line.lineNumber, "unexpected indentation");
      if (isSeqLine(line.trimmed)) break;
      const colonIdx = findMappingColon(line.trimmed, line.lineNumber);
      if (colonIdx === -1) fail(line.lineNumber, 'expected "key: value" mapping');
      const key = parseKey(line.trimmed.slice(0, colonIdx), line.lineNumber);
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        fail(line.lineNumber, `duplicate key "${key}"`);
      }
      pos += 1;
      obj[key] = parseValue(line.trimmed.slice(colonIdx + 1), expectedIndent, line.lineNumber);
    }
    return obj;
  };
  const parseSequence = (expectedIndent: number): YamlValue[] => {
    const items: YamlValue[] = [];
    while (pos < lines.length) {
      const line = lines[pos];
      if (!line || line.indent < expectedIndent) break;
      if (line.hasLeadingTab) fail(line.lineNumber, "tabs are not allowed for indentation");
      if (line.indent > expectedIndent) fail(line.lineNumber, "unexpected sequence indentation");
      if (!isSeqLine(line.trimmed)) break;
      const afterDash = line.trimmed.slice(1);
      const remainder = afterDash.trimStart();
      const itemIndent = line.indent + 1 + (afterDash.length - remainder.length);
      pos += 1;
      if (remainder === "") {
        const next = lines[pos];
        items.push(next && next.indent > expectedIndent ? parseBlock(next.indent) : null);
        continue;
      }
      const colonIdx = findMappingColon(remainder, line.lineNumber);
      if (colonIdx === -1) {
        items.push(parseInline(remainder, line.lineNumber));
        continue;
      }
      const entry: YamlObject = {
        [parseKey(remainder.slice(0, colonIdx), line.lineNumber)]: parseValue(
          remainder.slice(colonIdx + 1),
          itemIndent,
          line.lineNumber,
        ),
      };
      const next = lines[pos];
      if (next && next.indent > itemIndent) fail(next.lineNumber, "unexpected indentation");
      items.push(next && next.indent === itemIndent ? parseMapping(itemIndent, entry) : entry);
    }
    return items;
  };

  const first = lines[0];
  if (!first) return {};
  const result = parseBlock(first.indent);
  if (pos < lines.length) fail(lines[pos]?.lineNumber ?? 0, "unexpected content");
  if (result === null || Array.isArray(result) || typeof result !== "object") {
    throw new Error("Expected top-level YAML mapping for GitHub Actions workflow");
  }
  return result;
}
