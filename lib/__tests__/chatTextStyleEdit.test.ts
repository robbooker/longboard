import { expect, it } from "vitest";
import { toggleTextStyle, hasTextStyle, tidyTextStyles } from "../chatTextStyleEdit";
import { chatStyledParts, type TextStyle } from "../chatTextStyle";

// Check the actual rendered words after each edit, independently of button state.
function toggle(value: string, start: number, end: number, style: TextStyle, names?: string[]) {
  const next = toggleTextStyle(value, start, end, style, names);
  const parts = chatStyledParts(next.value);
  if (start === end || !value.slice(start, end).trim()) return next;
  const words = value.slice(start, end).replace(/[*~]/g, "").trim().split(/\s+/);
  const active = hasTextStyle(value, start, end, style);
  const drawn = parts.filter(p => !!p[style] !== active).map(p => p.text).join("");
  for (const word of words) expect(drawn, next.value).toContain(word);
  return next;
}

it("keeps edge spaces outside and the word selected", () => {
  expect(toggle("a  word  z", 1, 9, "bold")).toEqual({ value: "a  **word**  z", start: 5, end: 9 });
  expect(toggle("  ", 0, 2, "bold").value).toBe("  ");
});
it("distinguishes single, double and triple stars", () => {
  expect(toggle("**x**", 2, 3, "italic")).toEqual({ value: "***x***", start: 3, end: 4 });
  expect(toggle("*x*", 1, 2, "bold").value).toBe("***x***");
  expect(toggle("***x***", 3, 4, "bold").value).toBe("*x*");
  expect(toggle("***x***", 0, 7, "italic").value).toBe("**x**");
  expect(toggle("**x**", 0, 5, "bold")).toEqual({ value: "x", start: 0, end: 1 });
  expect(hasTextStyle("**x**", 2, 3, "italic")).toBe(false);
  expect(hasTextStyle("~~***x***~~", 5, 6, "strike")).toBe(true);
});
it("wraps nonempty lines separately", () => {
  const s = " a \n \n b ";
  expect(toggle(s, 0, s.length, "strike").value).toBe(" ~~a~~ \n \n ~~b~~ ");
});
for (const style of ["bold", "italic", "strike"] as const) {
  it("round trips " + style, () => {
    for (const value of ["hello", " two words ", "one\ntwo", " a \n \n b ", "🎲", ""]) {
      const next = toggle(value, 0, value.length, style);
      if (!value) expect(next.start).toBe(style === "italic" ? 1 : 2);
      expect(toggle(next.value, next.start, next.end, style).value).toBe(value);
    }
  });
}
it("recognizes a selected word within a longer styled phrase", () => {
  expect(hasTextStyle("**one two**", 6, 9, "bold")).toBe(true);
  expect(toggle("**one two**", 6, 9, "bold")).toEqual({ value: "one two", start: 4, end: 7 });
});

for (const [style, mark] of [["bold", "**"], ["italic", "*"], ["strike", "~~"]] as const) {
  it("leaves " + style + " after typing into a pair", () => {
    const empty = toggle("", 0, 0, style);
    const typed = empty.value.slice(0, empty.start) + "word" + empty.value.slice(empty.end);
    const done = toggle(typed, empty.start + 4, empty.start + 4, style);
    expect(chatStyledParts(done.value)).toEqual([{ text: "word", [style]: true }]);
    expect(done).toEqual({ value: typed, start: typed.length, end: typed.length });
    expect(typed.slice(0, done.start) + " more" + typed.slice(done.end)).toBe(mark + "word" + mark + " more");
  });
  it("combines separate " + style + " spans, then takes them off", () => {
    const text = mark + "one" + mark + " two " + mark + "three" + mark;
    expect(hasTextStyle(text, 0, text.length, style)).toBe(false);
    const next = toggle(text, 0, text.length, style);
    expect(next.value).toBe(mark + "one two three" + mark);
    expect(toggle(next.value, next.start, next.end, style).value).toBe("one two three");
  });
}
it("steps through nested closers", () => {
  expect(toggle("***word***", 7, 7, "italic").start).toBe(8);
  expect(toggle("***word***", 7, 7, "bold").start).toBe(10);
});
it("keeps other styles when expanding a partial style", () => {
  expect(toggle("*very* strong today", 0, 19, "italic").value).toBe("*very strong today*");
  const s = "**one** and ~~two~~";
  expect(toggle(s, 0, s.length, "bold").value).toBe("**one and ~~two~~**");
});
it.each([
  ["$TSLA", "TSLA"], ["#news", "news"], ["@Bob", "Bob"], ["running", "run"], ["unhappy", "happy"],
  ["@Bob Smith", "Bob"], ["@Bob Smith", "Smith"], ["@Mary Jane Watson", "Jane"],
])("expands a partial selection in %s", (text, word) => {
  const start = text.indexOf(word);
  expect(toggle(text, start, start + word.length, "bold").value).toBe("**" + text + "**");
});
it("never reports raw marks as pressed", () => {
  expect(hasTextStyle("$**TSLA**", 3, 7, "bold")).toBe(false);
});

it("uses the known display name to keep following prose outside", () => {
  expect(toggle("Hi @Bob Smith welcome", 8, 13, "italic", ["Bob Smith"]).value).toBe("Hi *@Bob Smith* welcome");
});
it("removes every selected pair when all the words are already bold", () => {
  expect(toggle("**one** **two**", 0, 15, "bold").value).toBe("one two");
});

it("keeps a selected URL path inside its address", () => {
  expect(toggle("see https://x.com/word", 18, 22, "bold").value).toBe("see **https://x.com/word**");
});
it.each([
  ["pre-market high", "market"], ["up 48.7% today", "48.7"], ["+15% day", "+15%"], ["-5% day", "-5%"], ["10:30 AM", "30"],
  ["1,000,000 shares", "000"], ["over/under", "under"], ["wait...what", "what"], ["\u{1f525}BIG news", "BIG"], ["A&B", "B"],
  ["\u2014 no way \u2014", "\u2014 no way \u2014"], ["don't chase", "don"], ["#1 stock", "1"], ["~5% up", "~5%"], ["x.com/a now", "com"],
])("a chosen part of %s draws and comes off again", (text, words) => {
  const at = text.indexOf(words);
  for (const style of ["bold", "italic", "strike"] as const) {
    const on = toggle(text, at, at + words.length, style);
    expect(hasTextStyle(on.value, on.start, on.end, style)).toBe(true);
    expect(toggleTextStyle(on.value, on.start, on.end, style).value).toBe(text);
  }
});

// "B" and "I" press the button, anything else is typed at the caret.
function type(...steps: string[]) {
  let now = { value: "", start: 0, end: 0 };
  for (const step of steps) {
    const style = ({ B: "bold", I: "italic", S: "strike" } as const)[step];
    if (style) now = toggleTextStyle(now.value, now.start, now.end, style);
    else {
      const at = now.start + step.length;
      now = { value: now.value.slice(0, now.start) + step + now.value.slice(now.end), start: at, end: at };
    }
  }
  return now.value;
}
it.each([
  [["this is ", "B", "very ", "B", "good"], "this is **very** good"],
  [["B", "hello ", "B"], "**hello** "],
  [["this is", "B", " very", "B", " good"], "this is **very** good"],
  [["I", "one ", "I", "two"], "*one* two"], [["S", "one ", "S", "two"], "~~one~~ two"],
  [["B", "I", "both ", "I", "bold ", "B", "plain"], "***both* bold** plain"],
  [["B", " ", "B", "x"], " x"], [["a ", "B", "b", "B", " ", "B", "c", "B"], "a **b** **c**"],
])("typing %j leaves the style where it was turned off", (steps, value) => {
  expect(type(...steps)).toBe(value);
});
it("shows a button as pressed while the next letter would be styled", () => {
  expect(hasTextStyle("**word**", 4, 4, "bold")).toBe(true);
  expect(hasTextStyle("**word **", 7, 7, "bold")).toBe(true);
  expect(hasTextStyle("****", 2, 2, "bold")).toBe(true);
  expect(hasTextStyle("**word**", 4, 4, "italic")).toBe(false);
  expect(hasTextStyle("**word** ", 9, 9, "bold")).toBe(false);
});
it.each([
  ["@Buddy what is the float on TSLA today", "float"], ["long TSLA @ 245 stop 240 target 260", "stop"],
  ["@Bob thanks for the chart", "chart"], ["@Bob Smith thanks", "thanks"],
])("styles only the chosen word in %s", (text, word) => {
  expect(toggle(text, text.indexOf(word), text.indexOf(word) + word.length, "bold").value).toBe(text.replace(word, "**" + word + "**"));
});
it.each([
  ["this is **very good **", "this is **very good**"], ["**one\ntwo**", "**one**\n**two**"], ["*one\n\n two *", "*one*\n\n *two*"],
  ["~~gone ~~ now", "~~gone~~  now"], ["***both ***", "***both***"], ["**hello **", "**hello**"],
  ["2 ** 3 ** 4", "2 ** 3 ** 4"], ["5* and 6*", "5* and 6*"], ["* one\n* two", "* one\n* two"], ["**a** **b**", "**a** **b**"],
  ["f*** this ***", "f*** this ***"], ["*see note", "*see note"], ["plain", "plain"],
])("tidies %j before it is sent", (text, sent) => {
  expect(tidyTextStyles(text)).toBe(sent);
});
it("tidies a long message quickly", () => {
  const start = performance.now();
  for (const piece of ["**a ", "*a\n", "**a **", "~~a\n b~~ ", "*", "(*a "]) tidyTextStyles(piece.repeat(3000).slice(0, 10000));
  expect(performance.now() - start).toBeLessThan(300);
});
