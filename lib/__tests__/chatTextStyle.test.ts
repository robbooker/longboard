import { expect, it } from "vitest";
import { chatPreviewText, chatStylePairs, styleMarks, chatStyledParts as parts, plainChatText } from "../chatTextStyle";

it.each([
  "", "hello\nthere", "_no_", "5*3*2", "2 ** 3 ** 4", "s**t and f**k", "f*** this ***",
  "*****", "* item one", "*footnote", "$5* and $6*", "~5% to ~10%", "~~ ", "**",
  "é**hi**", "2~~hi~~", "_**hi**", "@*hi*", "$**hi**", "*hi*2", "*hi*é", "**a **",
  "*a\nb*", "**a\nb**", "~~a\rb~~", "~~ ** ~~", "~~**~~", "** a**", "*a *", "*x*abc",
  "that ****er is a b****", "holy ****ing sh**", "src/**/*.ts and lib/**/*.ts", "/*comment*/", "x=**p; y=**q;",
  "https://x.com/a*b*c/~~x~~", "robbooker.com/a**b**", "https://example.com/*",
])("leaves %j intact", text => {
  expect(parts(text)).toEqual([{ text }]);
});

it("pairs nested runs and leaves surplus closing marks inside", () => {
  expect(parts("**bold *and italic***")).toEqual([
    { text: "bold ", bold: true }, { text: "and italic", bold: true, italic: true },
  ]);
  expect(parts("***one** two*")).toEqual([
    { text: "one", bold: true, italic: true }, { text: " two", italic: true },
  ]);
  expect(parts("***both***")).toEqual([{ text: "both", bold: true, italic: true }]);
  expect(parts("~~**x**~~")).toEqual([{ text: "x", strike: true, bold: true }]);
  expect(parts("**a***")).toEqual([{ text: "a*", bold: true }]);
  expect(parts("*a **b***")).toEqual([{ text: "a ", italic: true }, { text: "b", italic: true, bold: true }]);
  expect(parts("(**x**b)\n~~y~~ *z*!")).toEqual([
    { text: "(" }, { text: "x", bold: true }, { text: "b)\n" }, { text: "y", strike: true },
    { text: " " }, { text: "z", italic: true }, { text: "!" },
  ]);
});

it("protects internal marks in wrapped and unwrapped addresses", () => {
  expect(parts("**https://x.com/a** ~~robbooker.com~~")).toEqual([
    { text: "https://x.com/a", bold: true }, { text: " " }, { text: "robbooker.com", strike: true },
  ]);
  expect(parts("*https://x.com/a**b~~c*")).toEqual([{ text: "https://x.com/a**b~~c", italic: true }]);
});

it("cleans clipped double openers for previews only", () => {
  expect(plainChatText("**hi** ~~you~~ *me* **more", true)).toBe("hi you me more");
  expect(plainChatText("~~cut *note 2 ** 3 s**t", true)).toBe("cut *note 2 ** 3 s**t");
  expect(plainChatText("***one** two*")).toBe("one two");
  expect(plainChatText("*footnote")).toBe("*footnote");
});

it("does not repeatedly search for missing closers", () => {
  const inputs = ["*a ", "**a ", "~~a ", "*"].map(s => s.repeat(4000).slice(0, 4000));
  const start = performance.now();
  for (let i = 0; i < 20; i++) for (const s of inputs) expect(parts(s)).toEqual([{ text: s }]);
  const closed = "**a** *b* ~~c~~ ".repeat(250);
  for (let i = 0; i < 20; i++) expect(plainChatText(closed)).toBe("a b c ".repeat(250));
  expect(performance.now() - start).toBeLessThan(1000);
});

it("keeps all literal characters in order and drops only balanced pairs on their own line", () => {
  let seed = 9243;
  const pick = () => (seed = (seed * 16807) % 2147483647);
  for (let i = 0; i < 3000; i++) {
    const text = Array.from({ length: pick() % 80 }, () => "*~a .@\n"[pick() % 7]).join("");
    const joined = parts(text).map(p => p.text).join("");
    const source = text.split("");
    for (const { start, end, style } of chatStylePairs(text)) {
      const mark = styleMarks[style];
      for (const at of [start, end]) {
        expect(source.slice(at, at + mark.length).join("")).toBe(mark);
        source.fill("", at, at + mark.length);
      }
    }
    expect(joined).toBe(source.join(""));
    const literal = (s: string) => s.replace(/[*~]/g, "");
    expect(literal(joined)).toBe(literal(text));
    joined.split("\n").forEach((line, j) => {
      const raw = text.split("\n")[j];
      let pos = 0;
      for (const ch of line) {
        pos = raw.indexOf(ch, pos);
        if (pos < 0) throw Error(text);
        pos++;
      }
      for (const mark of ["*", "~"]) {
        const removed = raw.split(mark).length - line.split(mark).length;
        if (removed % (mark === "*" ? 2 : 4)) throw Error(text);
      }
    });
    if (!chatStylePairs(text).length) expect(joined).toBe(text);
    expect(plainChatText(text)).toBe(joined);
    const words = "a" + text.replace(/[~*\n]/g, "a") + "z";
    const mark = ["*", "**", "~~", "***", "~~**"][pick() % 5];
    const styled = mark + words + mark.split("").reverse().join("");
    expect(plainChatText(styled)).toBe(words);
  }
});

it.each(["(1.05)*(1.05)*(1.05)", '"*" and "*"', "*.* and *.*", "#%&*! this #%&*!", "*!wow*"])("preserves old punctuation in %s", text => {
  expect(parts(text)).toEqual([{ text }]);
});
it("keeps complete unpaired openers in previews", () => {
  expect(chatPreviewText("**Not advice")).toBe("**Not advice");
  expect(chatPreviewText("**" + "a".repeat(94), 96)).toBe("a".repeat(94));
  expect(chatPreviewText("**answer**", 96)).toBe("answer");
  expect(plainChatText("**Not advice")).toBe("**Not advice");
  expect(plainChatText("~~Not advice")).toBe("~~Not advice");
});

it("allows opening brackets, quotes, emoji and tags", () => {
  for (const word of ["(hello)", '"hello"', "🎲", "$TSLA", "@Bob", "#topic", "123", "école"])
    expect(parts("“**" + word + "**”")[1]).toEqual({ text: word, bold: true });
});

it.each([
  ["**+15%** day", "+15%", "bold"], ["**-5%** day", "-5%", "bold"], ["*-5%* day", "-5%", "italic"],
  ["pre-**market** high", "market", "bold"], ["pre-*market* high", "market", "italic"],
  ["\u{1f525}**BIG**", "BIG", "bold"], ["\u{1f525}*BIG*", "BIG", "italic"], ["Note:**now**", "now", "bold"],
  ["over/*under*", "under", "italic"], ["**~5%** up", "~5%", "bold"], ["*...ok*", "...ok", "italic"],
  ["**\u2014 no way \u2014**", "\u2014 no way \u2014", "bold"],
])("draws %s", (text, words, style) => {
  expect(parts(text).filter(part => part[style as "bold"]).map(part => part.text)).toEqual([words]);
});
