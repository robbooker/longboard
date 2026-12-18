import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SECOND_PAYCHECK_MEDIA } from "@/lib/webinar/secondPaycheckMedia";
import { safeHttpsUrl } from "@/lib/webinar/secondPaycheck";

describe("Second Paycheck captions", () => {
  it("every caption URL survives safeHttpsUrl and points at a file in public/", () => {
    expect(SECOND_PAYCHECK_MEDIA.captions.map((t) => t.lang)).toEqual(["en", "de", "es"]);
    for (const track of SECOND_PAYCHECK_MEDIA.captions) {
      for (const url of [track.mainUrl, track.mainVerticalUrl]) {
        expect(safeHttpsUrl(url)).toBe(url);
        const file = path.join(process.cwd(), "public", new URL(url!).pathname);
        expect(existsSync(file)).toBe(true);
        const vtt = readFileSync(file, "utf8");
        expect(vtt.startsWith("WEBVTT")).toBe(true);
        expect((vtt.match(/-->/g) ?? []).length).toBe(174);
      }
      const intro = readFileSync(path.join(process.cwd(), "public", new URL(track.introUrl!).pathname), "utf8");
      expect(safeHttpsUrl(track.introUrl)).toBe(track.introUrl);
      expect((intro.match(/-->/g) ?? []).length).toBe(31);
    }
  });
});
