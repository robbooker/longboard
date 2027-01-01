import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TV_TRAINING } from "@/content/bscOfferCopy";

// The Training Library on Rob Booker TV: a "Coming in January" band on the home page, no sign-in.
describe("TV Training Library", () => {
  it("says it is coming in January, with no sign-in needed", () => {
    expect(TV_TRAINING.title).toBe("Training Library");
    expect(TV_TRAINING.coming).toBe("Coming in January");
    expect(TV_TRAINING.when).toContain("in January.");
    expect(TV_TRAINING.when).toMatch(/No sign-in needed/);
    expect(TV_TRAINING.topics).toEqual(["Entries", "Exits", "Risk", "Trade selection"]);
  });

  it("has no em dashes and never says live", () => {
    for (const text of [TV_TRAINING.title, TV_TRAINING.coming, TV_TRAINING.description, TV_TRAINING.when, ...TV_TRAINING.topics]) {
      expect(text).not.toMatch(/—/);
      expect(text).not.toMatch(/\blive\b/i);
    }
  });

  it("is on the TV home page, above the email sign-up", () => {
    const home = readFileSync(join(__dirname, "..", "..", "components/tv/TvHome.tsx"), "utf8");
    const band = home.indexOf("<TvTrainingBand />");
    expect(band).toBeGreaterThan(0);
    expect(band).toBeLessThan(home.indexOf("<TvSubscribeBand"));
  });
});
