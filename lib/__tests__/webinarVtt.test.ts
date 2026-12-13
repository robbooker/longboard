import { describe, expect, it } from "vitest";
import { activeCueAt, parseVtt } from "@/lib/webinar/vtt";

describe("parseVtt", () => {
  it("parses normal cues, hours format, BOM + CRLF, multi-line text, and strips tags/cue IDs/NOTE blocks", () => {
    const sample =
      "\uFEFFWEBVTT - Second Paycheck\r\n\r\n" +
      "NOTE\r\nThis comment block should be ignored completely.\r\n\r\n" +
      "STYLE\r\n::cue { color: yellow; }\r\n\r\n" +
      "1\r\n" +
      "00:01.500 --> 00:04.250 align:center position:50%\r\n" +
      "<v Rob Booker>Welcome to the <i>briefing</i>.</v>\r\n\r\n" +
      "cue-two\r\n" +
      "01:02:03.100 --> 01:02:06.900\r\n" +
      "First line &amp; second part\r\n" +
      "<c.highlight>Second line</c>\r\n\r\n" +
      "NOTE single line note\r\n\r\n" +
      "not-a-timestamp\r\n" +
      "broken line without arrow\r\n\r\n" +
      "00:10.000 --> 00:08.000\r\n" +
      "End before start should be skipped\r\n\r\n" +
      "00:99:00.000 --> 00:99:05.000\r\n" +
      "Invalid minutes should be skipped\r\n";

    const cues = parseVtt(sample);
    expect(cues).toEqual([
      {
        start: 1.5,
        end: 4.25,
        text: "Welcome to the briefing.",
      },
      {
        start: 3723.1,
        end: 3726.9,
        text: "First line & second part\nSecond line",
      },
    ]);
  });

  it("ignores malformed inputs cleanly without throwing", () => {
    expect(parseVtt("")).toEqual([]);
    expect(parseVtt("WEBVTT\n\n-->\nempty")).toEqual([]);
    expect(parseVtt("WEBVTT\n\n00:01.000 --> 00:02.000\n   \n<i></i>")).toEqual([]);
  });

  it("treats whitespace-only lines as blank block separators", () => {
    const sample =
      "WEBVTT\n" +
      "   \n" +
      "00:01.000 --> 00:03.000\n" +
      "First cue\n" +
      "\t  \n" +
      "NOTE comment separated by tabs\n" +
      "    \t \n" +
      "00:04.000 --> 00:06.000\n" +
      "Second cue\n" +
      "  \n" +
      "  \n" +
      "00:07.000 --> 00:09.000\n" +
      "Third cue";

    expect(parseVtt(sample)).toEqual([
      { start: 1, end: 3, text: "First cue" },
      { start: 4, end: 6, text: "Second cue" },
      { start: 7, end: 9, text: "Third cue" },
    ]);
  });

  it("accepts comma milliseconds in mm:ss,ttt and hh:mm:ss,ttt timestamps", () => {
    const sample =
      "WEBVTT\n\n" +
      "00:01,000 --> 00:03,500\n" +
      "Comma millis\n\n" +
      "01:02:03,450 --> 01:02:05,75\n" +
      "Hours with comma millis";

    expect(parseVtt(sample)).toEqual([
      { start: 1, end: 3.5, text: "Comma millis" },
      { start: 3723.45, end: 3725.75, text: "Hours with comma millis" },
    ]);
  });

  it("decodes decimal/hex numeric entities and named WebVTT entities without double-decoding", () => {
    const sample =
      "WEBVTT\n\n" +
      "00:01.000 --> 00:03.000\n" +
      "It&#39;s &#x27;quoted&#X27; &amp; &quot;ready&quot; &lt;tag&gt; &amp;lt;\n\n" +
      "00:04.000 --> 00:06.000\n" +
      "&lrm;Left&nbsp;Right&rlm; &#65; &#x42; &#x110000; &unknown;";

    expect(parseVtt(sample)).toEqual([
      {
        start: 1,
        end: 3,
        text: "It's 'quoted' & \"ready\" <tag> &lt;",
      },
      {
        start: 4,
        end: 6,
        text: "\u200ELeft\u00A0Right\u200F A B &#x110000; &unknown;",
      },
    ]);
  });
});

describe("activeCueAt", () => {
  const cues = [
    { start: 2, end: 5, text: "First" },
    { start: 8, end: 12, text: "Second" },
    { start: 10, end: 14, text: "Overlapping later start" },
  ];

  it("returns null before first cue, in a gap, at cue end, and after last cue", () => {
    expect(activeCueAt(cues, 0)).toBeNull();
    expect(activeCueAt(cues, 1.99)).toBeNull();
    expect(activeCueAt(cues, 5)).toBeNull();
    expect(activeCueAt(cues, 6.5)).toBeNull();
    expect(activeCueAt(cues, 14)).toBeNull();
    expect(activeCueAt(cues, 99)).toBeNull();
    expect(activeCueAt(cues, Number.NaN)).toBeNull();
  });

  it("returns the matching cue inside its range and prefers the latest start on overlap", () => {
    expect(activeCueAt(cues, 2)?.text).toBe("First");
    expect(activeCueAt(cues, 3.5)?.text).toBe("First");
    expect(activeCueAt(cues, 9)?.text).toBe("Second");
    expect(activeCueAt(cues, 10)?.text).toBe("Overlapping later start");
    expect(activeCueAt(cues, 11.5)?.text).toBe("Overlapping later start");
    expect(activeCueAt(cues, 13.5)?.text).toBe("Overlapping later start");
  });
});
