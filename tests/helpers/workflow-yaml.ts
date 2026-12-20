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

interface ScanState {
  inSingle: boolean;
  inDouble: boolean;
  bracketDepth: number;
  braceDepth: number;
}

function scanYamlChars(
  text: string,
  onUnquoted: (ch: string, index: number, state: ScanState) => boolean | void,
): ScanState {
  const state: ScanState = { inSingle: false, inDouble: false, bracketDepth: 0, braceDepth: 0 };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? "";
    if (state.inDouble) {
      if (ch === "\\") i += 1;
      else if (ch === '"') state.inDouble = false;
      continue;
    }
    if (state.inSingle) {
      if (ch === "'") {
        if (text[i + 1] === "'") i += 1;
        else state.inSingle = false;
      }
      continue;
    }

    if (ch === '"') {
      state.inDouble = true;
    } else if (ch === "'") {
      state.inSingle = true;
    } else {
      if (onUnquoted(ch, i, state) === true) break;
      if (ch === "[") state.bracketDepth += 1;
      else if (ch === "]") state.bracketDepth -= 1;
      else if (ch === "{") state.braceDepth += 1;
      else if (ch === "}") state.braceDepth -= 1;
    }
  }

  return state;
}

function stripInlineComment(value: string): string {
  let commentIndex = -1;
  scanYamlChars(value, (ch, i) => {
    if (ch === "#" && (i === 0 || /\s/.test(value[i - 1] ?? ""))) {
      commentIndex = i;
      return true;
    }
  });
  return (commentIndex === -1 ? value : value.slice(0, commentIndex)).trimEnd();
}

function findMappingColon(text: string): number {
  let colonIndex = -1;
  scanYamlChars(text, (ch, i, state) => {
    if (
      ch === ":" &&
      state.bracketDepth === 0 &&
      state.braceDepth === 0 &&
      (i === text.length - 1 || /\s/.test(text[i + 1] ?? ""))
    ) {
      colonIndex = i;
      return true;
    }
  });
  return colonIndex;
}

function splitFlowItems(inner: string, lineNumber: number): string[] {
  const parts: string[] = [];
  let start = 0;
  const state = scanYamlChars(inner, (ch, i, current) => {
    if (ch === "," && current.bracketDepth === 0 && current.braceDepth === 0) {
      parts.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  });

  if (state.inSingle || state.inDouble || state.bracketDepth !== 0 || state.braceDepth !== 0) {
    throw new Error(`Invalid YAML flow collection on line ${String(lineNumber)}: unclosed token`);
  }

  const tail = inner.slice(start).trim();
  if (tail.length > 0) parts.push(tail);
  return parts;
}

function parseQuotedString(raw: string, lineNumber: number): string {
  const quote = raw[0];
  if (raw.length < 2 || raw[raw.length - 1] !== quote) {
    throw new Error(`Invalid YAML string on line ${String(lineNumber)}: unclosed quote`);
  }

  if (quote === "'") {
    const inner = raw.slice(1, -1);
    for (let i = 0; i < inner.length; i += 1) {
      if (inner[i] === "'") {
        if (inner[i + 1] === "'") i += 1;
        else throw new Error(`Invalid YAML single-quoted string on line ${String(lineNumber)}`);
      }
    }
    return inner.replaceAll("''", "'");
  }

  try {
    return JSON.parse(raw) as string;
  } catch {
    throw new Error(`Invalid YAML double-quoted string on line ${String(lineNumber)}`);
  }
}

function parseMappingKey(rawKey: string, lineNumber: number): string {
  const key = rawKey.trim();
  if (key.length === 0) throw new Error(`Empty YAML mapping key on line ${String(lineNumber)}`);
  return key.startsWith('"') || key.startsWith("'") ? parseQuotedString(key, lineNumber) : key;
}

function parseScalarOrFlow(rawValue: string, lineNumber: number): YamlValue {
  const value = stripInlineComment(rawValue).trim();
  if (value === "" || value === "null" || value === "~") return null;
  if (value.startsWith('"') || value.startsWith("'")) return parseQuotedString(value, lineNumber);

  if (value.startsWith("[")) {
    if (!value.endsWith("]")) {
      throw new Error(`Invalid YAML flow sequence on line ${String(lineNumber)}: unclosed '['`);
    }
    const inner = value.slice(1, -1).trim();
    return inner === ""
      ? []
      : splitFlowItems(inner, lineNumber).map((item) => parseScalarOrFlow(item, lineNumber));
  }

  if (value.startsWith("{")) {
    if (!value.endsWith("}")) {
      throw new Error(`Invalid YAML flow mapping on line ${String(lineNumber)}: unclosed '{'`);
    }
    const inner = value.slice(1, -1).trim();
    const obj: YamlObject = {};
    if (inner === "") return obj;
    for (const entry of splitFlowItems(inner, lineNumber)) {
      const colonIdx = findMappingColon(entry);
      if (colonIdx === -1) {
        throw new Error(
          `Invalid YAML flow mapping entry on line ${String(lineNumber)}: "${entry}"`,
        );
      }
      const key = parseMappingKey(entry.slice(0, colonIdx), lineNumber);
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        throw new Error(`Duplicate YAML key "${key}" on line ${String(lineNumber)}`);
      }
      obj[key] = parseScalarOrFlow(entry.slice(colonIdx + 1), lineNumber);
    }
    return obj;
  }

  if (value === "true") return true;
  if (value === "false") return false;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return Number(value);
  return value;
}

function parseBlockScalar(
  rawLines: string[],
  startIndex: number,
  parentIndent: number,
  indicator: string,
): { value: string; nextIndex: number } {
  const style = indicator[0];
  const chomp = indicator.slice(1);
  const contentLines: string[] = [];
  let blockIndent: number | null = null;
  let index = startIndex;

  while (index < rawLines.length) {
    const rawLine = rawLines[index] ?? "";
    if (rawLine.trim() === "") {
      contentLines.push("");
      index += 1;
      continue;
    }

    const leadingSpaces = rawLine.length - rawLine.trimStart().length;
    if (leadingSpaces <= parentIndent) break;
    if (blockIndent === null) blockIndent = leadingSpaces;
    contentLines.push(rawLine.slice(Math.min(blockIndent, leadingSpaces)));
    index += 1;
  }

  while (contentLines.length > 0 && contentLines[contentLines.length - 1] === "" && chomp !== "+") {
    contentLines.pop();
  }

  const text =
    style === ">"
      ? contentLines.reduce((acc, line, idx) => {
          if (idx === 0) return line;
          return line === "" || contentLines[idx - 1] === "" ? `${acc}\n${line}` : `${acc} ${line}`;
        }, "")
      : contentLines.join("\n");

  return { value: chomp === "-" ? text : `${text}\n`, nextIndex: index };
}

class YamlParser {
  private readonly rawLines: string[];
  private readonly lines: SourceLine[] = [];
  private pos = 0;

  constructor(source: string) {
    this.rawLines = source.replace(/\r\n/g, "\n").split("\n");
    for (let i = 0; i < this.rawLines.length; i += 1) {
      const raw = this.rawLines[i] ?? "";
      const leading = raw.match(/^[ \t]*/)?.[0] ?? "";
      const trimmed = raw.trim();
      if (trimmed === "" || trimmed.startsWith("#")) continue;
      this.lines.push({
        lineNumber: i + 1,
        indent: leading.length,
        hasLeadingTab: leading.includes("\t"),
        trimmed,
      });
    }
  }

  parseDocument(): YamlObject {
    const first = this.lines[0];
    if (!first) return {};
    const result = this.parseBlock(first.indent);
    if (this.pos < this.lines.length) {
      throw new Error(
        `Unexpected YAML content on line ${String(this.lines[this.pos]?.lineNumber ?? 0)}`,
      );
    }
    if (result === null || Array.isArray(result) || typeof result !== "object") {
      throw new Error("Expected top-level YAML mapping for GitHub Actions workflow");
    }
    return result;
  }

  private assertNoLeadingTab(line: SourceLine): void {
    if (line.hasLeadingTab) {
      throw new Error(
        `Invalid YAML indentation on line ${String(line.lineNumber)}: tabs are not allowed`,
      );
    }
  }

  private parseBlock(expectedIndent: number): YamlValue {
    const current = this.lines[this.pos];
    if (!current) return null;
    this.assertNoLeadingTab(current);
    return current.trimmed === "-" || current.trimmed.startsWith("- ")
      ? this.parseSequence(expectedIndent)
      : this.parseMapping(expectedIndent);
  }

  private skipRawLinesTo(rawEndIndex: number): void {
    while (
      this.pos < this.lines.length &&
      (this.lines[this.pos]?.lineNumber ?? 0) - 1 < rawEndIndex
    ) {
      this.pos += 1;
    }
  }

  private parseValueAfterColon(
    afterColonRaw: string,
    parentIndent: number,
    lineNumber: number,
  ): YamlValue {
    const cleaned = stripInlineComment(afterColonRaw).trim();
    if (/^[|>][+-]?$/.test(cleaned)) {
      const block = parseBlockScalar(this.rawLines, lineNumber, parentIndent, cleaned);
      this.skipRawLinesTo(block.nextIndex);
      return block.value;
    }
    if (cleaned.length > 0) return parseScalarOrFlow(afterColonRaw, lineNumber);

    const next = this.lines[this.pos];
    if (next && next.indent > parentIndent) return this.parseBlock(next.indent);
    if (
      next &&
      next.indent === parentIndent &&
      (next.trimmed === "-" || next.trimmed.startsWith("- "))
    ) {
      return this.parseSequence(next.indent);
    }
    return null;
  }

  private parseMapping(expectedIndent: number): YamlObject {
    const obj: YamlObject = {};

    while (this.pos < this.lines.length) {
      const line = this.lines[this.pos];
      if (!line || line.indent < expectedIndent) break;
      this.assertNoLeadingTab(line);
      if (line.indent > expectedIndent) {
        throw new Error(`Unexpected YAML indentation on line ${String(line.lineNumber)}`);
      }
      if (line.trimmed === "-" || line.trimmed.startsWith("- ")) break;

      const colonIdx = findMappingColon(line.trimmed);
      if (colonIdx === -1) {
        throw new Error(
          `Invalid YAML mapping line ${String(line.lineNumber)}: expected "key: value"`,
        );
      }

      const key = parseMappingKey(line.trimmed.slice(0, colonIdx), line.lineNumber);
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        throw new Error(`Duplicate YAML key "${key}" on line ${String(line.lineNumber)}`);
      }

      this.pos += 1;
      obj[key] = this.parseValueAfterColon(
        line.trimmed.slice(colonIdx + 1),
        expectedIndent,
        line.lineNumber,
      );
    }

    return obj;
  }

  private parseSequence(expectedIndent: number): YamlValue[] {
    const items: YamlValue[] = [];

    while (this.pos < this.lines.length) {
      const line = this.lines[this.pos];
      if (!line || line.indent < expectedIndent) break;
      this.assertNoLeadingTab(line);
      if (line.indent > expectedIndent) {
        throw new Error(`Unexpected YAML sequence indentation on line ${String(line.lineNumber)}`);
      }
      if (!(line.trimmed === "-" || line.trimmed.startsWith("- "))) break;

      const afterDash = line.trimmed.slice(1);
      const remainder = afterDash.trimStart();
      const itemIndent = line.indent + 1 + (afterDash.length - remainder.length);
      this.pos += 1;

      if (remainder === "") {
        const next = this.lines[this.pos];
        items.push(next && next.indent > expectedIndent ? this.parseBlock(next.indent) : null);
        continue;
      }

      const colonIdx = findMappingColon(remainder);
      if (colonIdx !== -1) {
        const entryObj: YamlObject = {};
        const key = parseMappingKey(remainder.slice(0, colonIdx), line.lineNumber);
        entryObj[key] = this.parseValueAfterColon(
          remainder.slice(colonIdx + 1),
          itemIndent,
          line.lineNumber,
        );

        const next = this.lines[this.pos];
        if (next && next.indent >= itemIndent) {
          const rest = this.parseMapping(next.indent);
          for (const [restKey, restVal] of Object.entries(rest)) {
            if (Object.prototype.hasOwnProperty.call(entryObj, restKey)) {
              throw new Error(
                `Duplicate YAML key "${restKey}" near line ${String(next.lineNumber)}`,
              );
            }
            entryObj[restKey] = restVal;
          }
        }
        items.push(entryObj);
        continue;
      }

      items.push(parseScalarOrFlow(remainder, line.lineNumber));
    }

    return items;
  }
}

export function parseWorkflowYaml(source: string): YamlObject {
  return new YamlParser(source).parseDocument();
}
