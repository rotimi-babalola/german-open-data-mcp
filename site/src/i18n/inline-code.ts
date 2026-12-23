export interface InlineCodeSegment {
  kind: "text" | "code";
  value: string;
}

export function parseInlineCode(text: string): InlineCodeSegment[] {
  const segments: InlineCodeSegment[] = [];
  const pattern = /`([^`]+)`/g;
  let lastIndex = 0;

  for (const match of text.matchAll(pattern)) {
    const matchIndex = match.index ?? 0;
    if (matchIndex > lastIndex) {
      segments.push({ kind: "text", value: text.slice(lastIndex, matchIndex) });
    }
    const codeText = match[1];
    if (codeText !== undefined) {
      segments.push({ kind: "code", value: codeText });
    }
    lastIndex = matchIndex + match[0].length;
  }

  if (lastIndex < text.length) {
    segments.push({ kind: "text", value: text.slice(lastIndex) });
  }

  return segments;
}
