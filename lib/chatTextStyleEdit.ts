import { chatStylePairs, styleMarks, type TextStyle } from "./chatTextStyle";
import { rawChatTokens } from "./chatLinkTokens";
import { splitMemberMentions } from "./publicChatMentions";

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

// The spaces just typed before the caret: marks don't close after a space, so they wait outside.
function spaceBefore(value: string, at: number) {
  let start = at;
  while (start > 0 && /[^\S\r\n]/.test(value[start - 1])) start--;
  return start;
}

export function hasTextStyle(value: string, start: number, end: number, style: TextStyle) {
  if (start === end) {
    // Would the next letter typed here be in this style?
    const typed = value.slice(0, start) + "x" + value.slice(start);
    return covered(typed, start, start + 1, style, chatStylePairs(typed));
  }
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
    const keep = (a: number, b: number) => {
      if (a >= end || b <= start) return;
      start = Math.min(start, a);
      end = Math.max(end, b);
    };
    if (names.length) {
      let offset = 0;
      for (const part of splitMemberMentions(value, names)) {
        if (part.mention) keep(offset, offset + part.text.length);
        offset += part.text.length;
      }
    } else {
      // No names to check against (a direct message, an edit): a name is the word after the "@" and
      // the capitalized words that follow it.
      for (const match of value.matchAll(/@[\p{L}\p{N}_][^\s@*~]*(?: \p{Lu}[\p{L}\p{N}'\u2019-]*){0,3}/gu)) keep(match.index, match.index + match[0].length);
    }
  }
  return { start, end };
}

function caretEdit(value: string, caret: number, style: TextStyle) {
  // "**very |**": step out as "**very** |", so the style ends and the space stays.
  const at = spaceBefore(value, caret);
  const spaces = value.slice(at, caret);
  if (!spaces) return stepOut(value, at, style) ?? caretPair(value, at, style);
  const rest = value.slice(0, at) + value.slice(caret);
  const out = stepOut(rest, at, style);
  if (!out) return caretPair(value, caret, style);
  const next = out.start + spaces.length;
  return { value: out.value.slice(0, out.start) + spaces + out.value.slice(out.start), start: next, end: next };
}

// Leave the style the caret stands at the end of, or take away a pair with nothing in it.
function stepOut(value: string, at: number, style: TextStyle) {
  const mark = styleMarks[style];
  const size = mark.length;
  // A nested closer can start after another closing mark in the same run.
  let cursor = at;
  for (const pair of chatStylePairs(value)) {
    if (pair.end !== cursor) continue;
    cursor += styleMarks[pair.style].length;
    if (pair.style === style) return { value, start: cursor, end: cursor };
  }
  if (at >= size && value.startsWith(mark + mark, at - size) && !(style === "italic" && value.slice(at - 2, at + 2) === "****"))
    return { value: value.slice(0, at - size) + value.slice(at + size), start: at - size, end: at - size };
  // "this is** very|**": the space was typed inside the opening marks. Move it out in front of them.
  if (!value.startsWith(mark, at)) return null;
  const line = value.slice(value.lastIndexOf("\n", at - 1) + 1, at);
  const opener = line.lastIndexOf(mark);
  const inside = line.slice(opener + size);
  const words = inside.trimStart();
  if (opener < 0 || words === inside || !words || /[*~]/.test(inside)) return null;
  const from = at - line.length + opener;
  const next = value.slice(0, from) + inside.slice(0, inside.length - words.length) + mark + words + value.slice(at);
  if (!chatStylePairs(next).some(pair => pair.end === at && pair.style === style)) return null;
  return { value: next, start: at + size, end: at + size };
}

function caretPair(value: string, at: number, style: TextStyle) {
  const mark = styleMarks[style];
  return { value: value.slice(0, at) + mark + mark + value.slice(at), start: at + mark.length, end: at + mark.length };
}

/**
 * What goes out when a message is sent with a style still on: "**very good **" and a style begun on
 * one line and ended on another would show their marks. Move the spaces out, and give each line its own.
 */
export function tidyTextStyles(value: string) {
  if (!/[*~]/.test(value)) return value;
  return value
    .replace(/(?<=^|[\s("'])(\*\*|~~|\*)(?=[^\s*~])([^*~]*\n[^*~]*[^\s*~])[^\S\n]*\1(?=$|\s)/g, (_, mark: string, body: string) =>
      body.replace(/^([^\S\n]*)(\S(?:.*\S)?)/gm, `$1${mark}$2${mark}`))
    .replace(/(?<=^|[\s("'])(\*{1,3}|~~)(?=[^\s*~])([^*~\n]*[^\s*~])([^\S\n]+)\1(?=$|\s)/gm, "$1$2$1$3")
    .trimEnd();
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
  if (start === end) return caretEdit(value, start, style);
  const pairs = chatStylePairs(value);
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
