/**
 * Minimal, browser-safe WebVTT parser and active-cue lookup.
 * Supports mm:ss.ttt, hh:mm:ss.ttt, comma milliseconds (mm:ss,ttt), UTF-8 BOM, CRLF,
 * whitespace-only separator lines, NOTE/STYLE/REGION blocks, cue IDs, cue settings,
 * multi-line cues, inline tag stripping, and named/numeric HTML entity decoding.
 */

export interface VttCue {
  start: number;
  end: number;
  text: string;
}

const TIMESTAMP_RE = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/;
const ENTITY_RE = /&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z]+);/g;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00A0",
  lrm: "\u200E",
  rlm: "\u200F",
};

function parseTimestamp(raw: string): number | null {
  const match = TIMESTAMP_RE.exec(raw.trim());
  if (!match) return null;
  const hours = match[1] !== undefined ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millisStr = match[4] ?? "0";
  const millis = Number(millisStr.padEnd(3, "0"));

  if (
    !Number.isFinite(hours) ||
    !Number.isFinite(minutes) ||
    !Number.isFinite(seconds) ||
    !Number.isFinite(millis) ||
    minutes >= 60 ||
    seconds >= 60
  ) {
    return null;
  }
  return hours * 3600 + minutes * 60 + seconds + millis / 1000;
}

function decodeHtmlEntity(match: string, body: string): string {
  if (body[0] === "#") {
    const isHex = body[1] === "x" || body[1] === "X";
    const codePoint = Number.parseInt(isHex ? body.slice(2) : body.slice(1), isHex ? 16 : 10);
    if (
      !Number.isFinite(codePoint) ||
      codePoint <= 0 ||
      codePoint > 0x10ffff ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff)
    ) {
      return match;
    }
    return String.fromCodePoint(codePoint);
  }
  const mapped = NAMED_ENTITIES[body.toLowerCase()];
  return mapped !== undefined ? mapped : match;
}

function cleanCueLine(line: string): string {
  return line
    .replace(/<[^>]*>/g, "")
    .replace(ENTITY_RE, decodeHtmlEntity)
    .trim();
}

/** Parse a WebVTT string into sorted cues. Malformed blocks are skipped without throwing. */
export function parseVtt(input: string): VttCue[] {
  if (typeof input !== "string" || !input) return [];

  const normalized = input.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  // Treat empty or whitespace-only lines as block separators.
  const blocks = normalized.split(/\n(?:[^\S\n]*\n)+/);
  const cues: VttCue[] = [];

  for (const rawBlock of blocks) {
    const lines = rawBlock.split("\n").map((l) => l.trimEnd());
    while (lines.length > 0 && lines[0].trim() === "") lines.shift();
    while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
    if (lines.length === 0) continue;

    const first = lines[0].trim();
    if (
      first === "WEBVTT" ||
      first.startsWith("WEBVTT ") ||
      first.startsWith("WEBVTT\t") ||
      first === "NOTE" ||
      first.startsWith("NOTE ") ||
      first.startsWith("NOTE\t") ||
      first === "STYLE" ||
      first.startsWith("STYLE ") ||
      first === "REGION" ||
      first.startsWith("REGION ")
    ) {
      continue;
    }

    let timingIndex = -1;
    if (lines[0].includes("-->")) {
      timingIndex = 0;
    } else if (lines.length > 1 && lines[1].includes("-->")) {
      timingIndex = 1;
    }
    if (timingIndex === -1) continue;

    const timingLine = lines[timingIndex];
    const arrowIndex = timingLine.indexOf("-->");
    if (arrowIndex === -1) continue;

    const startRaw = timingLine.slice(0, arrowIndex).trim();
    const afterArrow = timingLine.slice(arrowIndex + 3).trim();
    const endRaw = afterArrow.split(/\s+/)[0] ?? "";

    const start = parseTimestamp(startRaw);
    const end = parseTimestamp(endRaw);
    if (start === null || end === null || end <= start) continue;

    const textLines = lines
      .slice(timingIndex + 1)
      .map(cleanCueLine)
      .filter((line) => line.length > 0);
    if (textLines.length === 0) continue;

    cues.push({
      start,
      end,
      text: textLines.join("\n"),
    });
  }

  // Stable sort by start time ascending.
  return cues
    .map((cue, index) => ({ cue, index }))
    .sort((a, b) => (a.cue.start !== b.cue.start ? a.cue.start - b.cue.start : a.index - b.index))
    .map((entry) => entry.cue);
}

/**
 * Return the active cue at `seconds` (start <= seconds < end).
 * When multiple cues overlap, the cue with the latest start time wins.
 */
export function activeCueAt(cues: readonly VttCue[], seconds: number): VttCue | null {
  if (!Number.isFinite(seconds) || cues.length === 0) return null;
  let winner: VttCue | null = null;
  for (const cue of cues) {
    if (seconds >= cue.start && seconds < cue.end) {
      if (winner === null || cue.start >= winner.start) {
        winner = cue;
      }
    }
  }
  return winner;
}
