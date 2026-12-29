import { rawChatTokens } from "./chatLinkTokens";

export const styleMarks = { bold: "**", italic: "*", strike: "~~" };
export type TextStyle = keyof typeof styleMarks;
type Part = { text: string } & Partial<Record<TextStyle, true>>;
// What may stand before and after an opening mark. A single star is also used for footnotes, sums and file
// names in ordinary messages, so it asks for more than the double marks do.
const NOT_BEFORE_DOUBLE = /[\p{L}\p{N}_@$=\p{Pe}]$/u;
// "src/**/*.ts" is a file path, not an opening.
const NOT_AFTER_DOUBLE = /^(?:\s|\/|$)/;
// The emoji stand outside the brackets: inside them, V8 fails to match one right before "$".
const BEFORE_SINGLE = /(?:[\s\p{Ps}\p{Pi}"'\p{Pd}/:;,.&+|=>\u200d\ufe0f]|\p{Extended_Pictographic}|\p{Regional_Indicator})$/u;
const AFTER_SINGLE = /^[\p{L}\p{N}$@#\p{Ps}\p{Pi}*]|^\p{Extended_Pictographic}|^\p{Regional_Indicator}|^~~|^["']\S|^(?:[+\-\u2212\p{Pd}&~\u00b1\u2248<>]|\.{2,3}|\u2026) ?[\p{L}\p{N}$@#.]/u;
type Opening = { at: number; style: TextStyle; previous?: Opening; same?: Opening };

// Walk runs once. Each opener is pushed and popped at most once. The head for each
// style lets a failed close skip the entire stack, including thousands of unmatched marks.
export function chatStylePairs(text: string, clipped?: Set<number>) {
  const pairs: Array<{ start: number; end: number; style: TextStyle }> = [];
  if (!text.includes("*") && !text.includes("~~")) return pairs;
  let heads: Partial<Record<TextStyle, Opening>> = {};
  let top: Opening | undefined;
  let content = -1;
  let openedThrough = -1;
  function open(at: number, style: TextStyle) {
    top = heads[style] = { at, style, previous: top, same: heads[style] };
    openedThrough = at + styleMarks[style].length;
    if (style !== "italic") clipped?.add(at);
  }
  function pop() {
    const old = top!;
    heads[old.style] = old.same;
    top = old.previous;
  }

  let offset = 0;
  for (const token of rawChatTokens(text)) {
    let start = offset;
    offset += token.value.length;
    if (token.kind === "link") {
      // Only the suffix of an address can close a surrounding style.
      start = offset;
      while (start > 0 && /[*~]/.test(text[start - 1])) start--;
      content = start - 1;
    }
    for (let i = start; i < offset;) {
      const char = text[i];
      if (/[\r\n\u2028\u2029]/.test(char)) {
        // Only the final line can lose a closer to truncation.
        clipped?.clear();
        heads = {};
        top = undefined;
      } else if (char !== "*" && char !== "~") {
        if (!/\s/.test(char)) content = i;
      } else {
        let end = i + 1;
        while (end < offset && text[end] === char) end++;
        // "a b****" is a word somebody blanked out. Nothing here writes more than three in a row.
        if (end - i > 3) {
          content = end - 1;
          i = end;
          continue;
        }
        const before = text.slice(Math.max(0, i - 2), i);
        const after = text.slice(end, end + 6);
        let left = end - i;
        const closing: Opening[] = [];
        if (!/\s$/.test(before)) {
          while (left) {
            const double = left >= 2 ? heads[char === "*" ? "bold" : "strike"] : undefined;
            const italic = char === "*" && !/^[\p{L}\p{N}]/u.test(after) ? heads.italic : undefined;
            // A comment in code looks like this: /*note*/
            const single = italic && after[0] === "/" && text[italic.at - 1] === "/" ? undefined : italic;
            // A triple opening can also mean italic around bold: ***one** two*.
            if (left === 2 && single && double && top === single && single.previous === double &&
                single.at === double.at + 2) {
              pop();
              pop();
              clipped?.delete(double.at);
              open(double.at, "italic");
              closing.push({ at: double.at + 1, style: "bold" });
              left = 0;
              break;
            }
            const match = single && (!double || single.at > double.at) ? single : double;
            if (!match || match.at >= content) break;
            while (top !== match) pop();
            pop();
            closing.push(match);
            left -= styleMarks[match.style].length;
          }
        }
        // Assign the last marks to the outermost pair.
        let close = i + left;
        for (const pair of closing) {
          pairs.push({ start: pair.at, end: close, style: pair.style });
          clipped?.delete(pair.at);
          close += styleMarks[pair.style].length;
        }
        const single = char === "*" && end - i === 1;
        const boundary = !i || i === openedThrough || (single ? BEFORE_SINGLE.test(before) : !NOT_BEFORE_DOUBLE.test(before));
        const begins = single ? AFTER_SINGLE.test(after) : !NOT_AFTER_DOUBLE.test(after);
        if (!closing.length && token.kind === "text" && boundary && begins) {
          const style = char === "*" ? "bold" : "strike";
          for (let j = i; j + 1 < end; j += 2) open(j, style);
          if (char === "*" && left % 2) open(end - 1, "italic");
        }
        i = end;
        continue;
      }
      i++;
    }
  }

  return pairs;
}

function read(text: string, clipped?: Set<number>): Part[] {
  const pairs = chatStylePairs(text, clipped);
  if (!pairs.length && !clipped?.size) return [{ text }];
  const edges = new Map<number, { style: TextStyle; change: number }>();
  for (const { start, end, style } of pairs) {
    edges.set(start, { style, change: 1 });
    edges.set(end, { style, change: -1 });
  }
  const parts: Part[] = [];
  const active: Partial<Record<TextStyle, true>> = {};
  const depth = { bold: 0, italic: 0, strike: 0 };
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const edge = edges.get(i);
    if (!edge && !clipped?.has(i)) continue;
    if (i > from) parts.push({ text: text.slice(from, i), ...active });
    if (edge) {
      const { style, change } = edge;
      depth[style] += change;
      if (!depth[style]) delete active[style];
      else active[style] = true;
    }
    from = i + (edge ? styleMarks[edge.style].length : 2);
    i = from - 1;
  }
  if (from < text.length) parts.push({ text: text.slice(from) });
  return parts;
}

export function chatStyledParts(text: string) {
  return read(text);
}

export function plainChatText(text: string, clipped = false): string {
  return read(text, clipped ? new Set() : undefined).map(part => part.text).join("");
}

// Activity and pins arrive capped by SQL left(..., limit), measured in code points.
export function chatPreviewText(text: string, limit = 240) {
  return plainChatText(text, Array.from(text).length === limit);
}
