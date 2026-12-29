import { chatStylePairs, styleMarks, type TextStyle } from "./chatTextStyle";
import { rawChatTokens } from "./chatLinkTokens";
import { mentionCandidates, splitMemberMentions } from "./publicChatMentions";

type Pairs = ReturnType<typeof chatStylePairs>;
type Range = { start: number; end: number };

// Ignore the markers themselves when testing whether every selected word is styled.
function covered(value: string, start: number, end: number, style: TextStyle, pairs: Pairs) {
  const marks = new Set<number>();
  const depth = new Int32Array(value.length + 1);
  for (const pair of pairs) {
    const width = styleMarks[pair.style].length;
    for (let i = 0; i < width; i++) {
      marks.add(pair.start + i);
      marks.add(pair.end + i);
    }
    if (pair.style === style) {
      depth[pair.start + width]++;
      depth[pair.end]--;
    }
  }
  let active = 0;
  let found = false;
  for (let i = 0; i < end; i++) {
    active += depth[i];
    if (i < start || marks.has(i) || /\s/.test(value[i])) continue;
    if (!active) return false;
    found = true;
  }
  return found;
}

export function hasTextStyle(value: string, start: number, end: number, style: TextStyle) {
  return covered(value, start, end, style, chatStylePairs(value));
}

function widen(value: string, start: number, end: number, names: string[]) {
  for (const match of value.matchAll(/[$@#]?[\p{L}\p{N}\p{M}_]+/gu)) {
    const a = match.index;
    const b = a + match[0].length;
    if (a < end && b > start) {
      start = Math.min(start, a);
      end = Math.max(end, b);
    }
  }
  // Keep URLs intact when selecting a domain or a word in the path.
  let cursor = 0;
  for (const token of rawChatTokens(value)) {
    const next = cursor + token.value.length;
    if (token.kind === "link" && cursor < end && next > start) {
      start = Math.min(start, cursor);
      end = Math.max(end, next);
    }
    cursor = next;
  }
  if (value.includes("@")) {
    // Before lookup finishes, protect the longest possible display name.
    const candidates = names.length ? names : mentionCandidates(value);
    let offset = 0;
    for (const part of splitMemberMentions(value, candidates)) {
      const next = offset + part.text.length;
      if (part.mention && offset < end && next > start) {
        start = Math.min(start, offset);
        end = Math.max(end, next);
      }
      offset = next;
    }
  }
  return { start, end };
}

function caretEdit(value: string, at: number, style: TextStyle, pairs: Pairs) {
  const mark = styleMarks[style];
  const size = mark.length;
  // A nested closer can start after another closing mark in the same run.
  let cursor = at;
  for (const pair of pairs) {
    if (pair.end !== cursor) continue;
    cursor += styleMarks[pair.style].length;
    if (pair.style === style) return { value, start: cursor, end: cursor };
  }
  const remove = at >= size && value.startsWith(mark + mark, at - size) &&
    !(style === "italic" && value.slice(at - 2, at + 2) === "****");
  const next = remove
    ? value.slice(0, at - size) + value.slice(at + size)
    : value.slice(0, at) + mark + mark + value.slice(at);
  const caret = at + (remove ? -size : size);
  return { value: next, start: caret, end: caret };
}

export function toggleTextStyle(value: string, start: number, end: number, style: TextStyle, names: string[] = []) {
  const next = toggle(value, start, end, style, names);
  if (start === end || next.value.length <= value.length || hasTextStyle(next.value, next.start, next.end, style)) return next;
  // The marks would not draw where they stand (inside "10:30"): take everything up to the next spaces.
  while (start > 0 && /\S/.test(value[start - 1])) start--;
  while (end < value.length && /\S/.test(value[end])) end++;
  const wider = toggle(value, start, end, style, names);
  return hasTextStyle(wider.value, wider.start, wider.end, style) ? wider : { value, start, end };
}

function toggle(value: string, start: number, end: number, style: TextStyle, names: string[]) {
  const pairs = chatStylePairs(value);
  if (start === end) return caretEdit(value, start, style, pairs);
  const remove = covered(value, start, end, style, pairs);
  if (!remove) ({ start, end } = widen(value, start, end, names));

  // When a selection crosses one edge of a span, include the other edge too.
  for (const pair of pairs) {
    const after = pair.end + styleMarks[pair.style].length;
    if (pair.start >= end || after <= start) continue;
    if (pair.start < start && after > end && pair.style !== style) continue;
    if (!remove) {
      start = Math.min(start, pair.start);
      end = Math.max(end, after);
    }
  }

  const mark = styleMarks[style];
  const chars = value.split("");
  for (const pair of pairs) {
    if (pair.style !== style || pair.end <= start || pair.start >= end) continue;
    for (const at of [pair.start, pair.end]) chars.fill("", at, at + mark.length);
  }
  // Map the old selection through all removed marks, including enclosing ones.
  const before = chars.slice(0, start).join("");
  const body = chars.slice(start, end).join("");
  const after = chars.slice(end).join("");
  if (remove) return { value: before + body + after, start: before.length, end: before.length + body.length };

  const lines: Range[] = [];
  let lineStart = 0;
  for (const line of body.split("\n")) {
    const words = line.trim();
    if (words) {
      const at = lineStart + line.indexOf(words);
      lines.push({ start: at, end: at + words.length });
    }
    lineStart += line.length + 1;
  }
  if (!lines.length) return { value, start, end };
  let result = "";
  let offset = 0;
  for (const line of lines) {
    result += body.slice(offset, line.start) + mark + body.slice(line.start, line.end) + mark;
    offset = line.end;
  }
  const inset = lines.length === 1 ? mark.length : 0;
  return {
    value: before + result + body.slice(offset) + after,
    start: before.length + lines[0].start + inset,
    end: before.length + result.length - inset,
  };
}
