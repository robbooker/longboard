import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DESIGN_VOTE_ENTRIES, DESIGN_VOTE_OFFER_ON, DESIGN_VOTE_OFFER_URL, DESIGN_VOTE_OPEN, DESIGN_VOTE_REVEAL, DESIGN_VOTE_SCREENS } from "@/content/designVote";
import { DESIGN_VOTE_CLOSES_AT, DESIGN_VOTE_PRIZE_LINE, DESIGN_VOTE_RULES, DESIGN_VOTE_RULES_FINAL, DESIGN_VOTE_RULES_TITLE, DESIGN_VOTE_SPONSOR, designVoteClosesLabel } from "@/content/designVoteRules";
import { designVoteContentProblems } from "../designVote/ballot";
import { designVoteEnded, designVoteFlags, designVoteOfferUrl } from "../designVote/flags";
import { extractTrackingFromUrl } from "../webinar/firstTouch";
import { SECOND_PAYCHECK_WEBINAR } from "../webinar/secondPaycheck";

// Checks the two content files as they are today. Whoever swaps in the real screens, designs and
// rules gets told here, in plain words, if something is off.
const root = process.cwd();
const briefingCloses = Date.parse(SECOND_PAYCHECK_WEBINAR.closesAtIso ?? "");
const whileOpen = briefingCloses - 1000;

describe("content/designVote.ts", () => {
  it("has no mistakes (ids, screens, pictures, nothing that gives a style away)", () => {
    expect(designVoteContentProblems({ screens: DESIGN_VOTE_SCREENS, entries: DESIGN_VOTE_ENTRIES })).toEqual([]);
  });

  it("is the real vote: three screens of ten designs, the same ten code names on each", () => {
    expect(DESIGN_VOTE_SCREENS).toEqual([
      { id: "room", label: "The main room, on a computer", width: 1600, height: 1000 },
      { id: "six", label: "Six rooms at once", width: 1600, height: 1000 },
      { id: "phone-room", label: "The main room, on a phone", width: 585, height: 1266 },
    ]);
    const names = ["Alder", "Aspen", "Cedar", "Elm", "Hazel", "Juniper", "Linden", "Maple", "Rowan", "Willow"];
    for (const screen of DESIGN_VOTE_SCREENS) expect(DESIGN_VOTE_ENTRIES.filter((entry) => entry.screen === screen.id).map((entry) => entry.style).sort()).toEqual(names);
    expect(DESIGN_VOTE_ENTRIES.length).toBe(30);
    // An id is ten random-looking letters and digits, and the picture is named by it.
    for (const entry of DESIGN_VOTE_ENTRIES) {
      expect(entry.id).toMatch(/^[a-z0-9]{10}$/);
      expect(entry.image).toBe(`/design-vote/${entry.id}.jpg`);
    }
  });

  it("every picture is exactly the size its screen says, so the page can keep its place before it loads", () => {
    // A JPEG says its size in its "start of frame" block: two bytes of height, then two of width.
    const sizeOf = (file: Buffer) => {
      for (let at = 2; at + 9 < file.length; ) {
        if (file[at] !== 0xff) throw new Error("not a JPEG");
        const marker = file[at + 1];
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: file.readUInt16BE(at + 7), height: file.readUInt16BE(at + 5) };
        at += 2 + file.readUInt16BE(at + 2);
      }
      throw new Error("no size found");
    };
    for (const entry of DESIGN_VOTE_ENTRIES) {
      const screen = DESIGN_VOTE_SCREENS.find((item) => item.id === entry.screen);
      expect({ image: entry.image, ...sizeOf(readFileSync(join(root, "public", entry.image))) }).toEqual({ image: entry.image, width: screen?.width, height: screen?.height });
    }
  });

  it("the folder holds exactly the pictures in the vote, and together they stay light", () => {
    const files = readdirSync(join(root, "public/design-vote")).sort();
    expect(files).toEqual(DESIGN_VOTE_ENTRIES.map((entry) => entry.image.replace("/design-vote/", "")).sort());
    expect(files.reduce((sum, file) => sum + statSync(join(root, "public/design-vote", file)).size, 0)).toBeLessThan(5_000_000);
  });

  it("every picture is a real file in public/design-vote/, and none is heavy", () => {
    for (const entry of DESIGN_VOTE_ENTRIES) {
      const file = join(root, "public", entry.image);
      expect(existsSync(file), `${entry.image} is missing from public/`).toBe(true);
      expect(statSync(file).size, `${entry.image} is over 400 KB`).toBeLessThan(400_000);
    }
  });

  it("no picture in public/design-vote/ is named after a style", () => {
    const words = new Set(DESIGN_VOTE_ENTRIES.flatMap((entry) => entry.style.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 3)));
    for (const file of readdirSync(join(root, "public/design-vote"))) for (const word of words) expect(file.toLowerCase(), `${file} names a style`).not.toContain(word);
  });

  it("the switches are booleans, and the server reads them as they are", () => {
    expect(typeof DESIGN_VOTE_OPEN).toBe("boolean");
    expect(typeof DESIGN_VOTE_REVEAL).toBe("boolean");
    const before = process.env.DESIGN_VOTE_TEST_FLAGS;
    delete process.env.DESIGN_VOTE_TEST_FLAGS;
    const during = Date.parse(DESIGN_VOTE_CLOSES_AT) - 1000;
    expect(designVoteFlags(during)).toEqual({ open: DESIGN_VOTE_OPEN, reveal: DESIGN_VOTE_REVEAL, rulesFinal: DESIGN_VOTE_RULES_FINAL, ended: false });
    expect(designVoteOfferUrl(whileOpen)).toBe(DESIGN_VOTE_OFFER_ON ? DESIGN_VOTE_OFFER_URL : null);
    if (before !== undefined) process.env.DESIGN_VOTE_TEST_FLAGS = before;
  });

  it("the vote is open, with names for finished voters, final rules, and the offer card linking to the video page", () => {
    expect([DESIGN_VOTE_OPEN, DESIGN_VOTE_REVEAL, DESIGN_VOTE_RULES_FINAL, DESIGN_VOTE_OFFER_ON]).toEqual([true, true, true, true]);
    // The briefing's own page, tagged so its sign-ups are credited to the vote on the registrations page.
    const [path, query] = DESIGN_VOTE_OFFER_URL.split("?");
    expect(path).toBe("/webinar");
    expect(extractTrackingFromUrl(query)).toEqual({ utm_source: "robbooker", utm_medium: "design_vote", utm_campaign: "second_paycheck_20261218", utm_content: "design_vote" });
  });

  it("the offer card goes away when the briefing closes, while the vote is still open", () => {
    const before = process.env.DESIGN_VOTE_TEST_FLAGS;
    delete process.env.DESIGN_VOTE_TEST_FLAGS;
    expect(briefingCloses).toBeLessThan(Date.parse(DESIGN_VOTE_CLOSES_AT));
    expect([designVoteOfferUrl(briefingCloses - 1), designVoteOfferUrl(briefingCloses)]).toEqual([DESIGN_VOTE_OFFER_URL, null]);
    expect(designVoteFlags(briefingCloses)).toMatchObject({ open: true, ended: false });
    // The browser test's switch: both stay open after their closing times, outside production only.
    const after = Date.parse(DESIGN_VOTE_CLOSES_AT) + 60_000;
    process.env.DESIGN_VOTE_TEST_FLAGS = "in-date";
    expect([designVoteFlags(after).ended, designVoteOfferUrl(after)]).toEqual([false, DESIGN_VOTE_OFFER_URL]);
    const env = process.env as Record<string, string | undefined>;
    const node = env.NODE_ENV;
    env.NODE_ENV = "production";
    expect([designVoteFlags(after).ended, designVoteOfferUrl(after)]).toEqual([true, null]);
    env.NODE_ENV = node;
    if (before === undefined) delete process.env.DESIGN_VOTE_TEST_FLAGS;
    else process.env.DESIGN_VOTE_TEST_FLAGS = before;
  });

  it("closes by itself: open through the closing minute, ended from the minute after", () => {
    expect(DESIGN_VOTE_CLOSES_AT).toBe("2027-01-08T23:59:00-06:00");
    const closes = Date.parse(DESIGN_VOTE_CLOSES_AT);
    expect(closes).toBe(Date.UTC(2027, 0, 9, 5, 59, 0));
    expect([designVoteEnded(closes - 1), designVoteEnded(closes), designVoteEnded(closes + 59_999), designVoteEnded(closes + 60_000), designVoteEnded(closes + 86_400_000)]).toEqual([false, false, false, true, true]);
    expect(designVoteFlags(closes + 60_000).ended).toBe(true);
    expect(designVoteEnded(Date.now(), "not a date")).toBe(false);
  });

  it("the test switch can never open the vote in production", () => {
    const env = process.env as Record<string, string | undefined>;
    const before = { flags: env.DESIGN_VOTE_TEST_FLAGS, node: env.NODE_ENV };
    const during = Date.parse(DESIGN_VOTE_CLOSES_AT) - 1000;
    env.DESIGN_VOTE_TEST_FLAGS = "open,reveal,rules-final";
    expect(designVoteFlags(during)).toEqual({ open: true, reveal: true, rulesFinal: true, ended: false });
    // Outside production the test switches can also force each state the other way.
    env.DESIGN_VOTE_TEST_FLAGS = "closed,no-reveal,draft-rules,ended,no-offer";
    expect(designVoteFlags(during)).toEqual({ open: false, reveal: false, rulesFinal: false, ended: true });
    expect(designVoteOfferUrl(whileOpen)).toBeNull();
    env.NODE_ENV = "production";
    expect(designVoteFlags(during)).toEqual({ open: DESIGN_VOTE_OPEN, reveal: DESIGN_VOTE_REVEAL, rulesFinal: DESIGN_VOTE_RULES_FINAL, ended: false });
    expect(designVoteOfferUrl(whileOpen)).toBe(DESIGN_VOTE_OFFER_ON ? DESIGN_VOTE_OFFER_URL : null);
    env.NODE_ENV = before.node;
    if (before.flags === undefined) delete env.DESIGN_VOTE_TEST_FLAGS;
    else env.DESIGN_VOTE_TEST_FLAGS = before.flags;
  });
});

describe("content/designVoteRules.ts", () => {
  it("covers every part the giveaway rules need", () => {
    const text = DESIGN_VOTE_RULES.map((section) => `${section.title} ${section.paragraphs.join(" ")}`).join(" ").toLowerCase();
    for (const part of ["no purchase necessary", "who can enter", "18 or older", "void where prohibited", "how to enter", "one entry per person", "entry period", "at random", "within seven days", "$150", "no cash alternative", "contacted", "14 days", "does not add you to any mailing list", "sponsor"]) expect(text, `the rules do not mention "${part}"`).toContain(part);
    for (const section of DESIGN_VOTE_RULES) expect(section.paragraphs.length).toBeGreaterThan(0);
  });

  it("is the text Rob approved, with the sponsor and the closing date each written in one place", () => {
    expect(DESIGN_VOTE_RULES_TITLE).toBe("Design Vote Giveaway: Official Rules");
    expect(DESIGN_VOTE_RULES.map((section) => section.title)).toEqual(["No purchase necessary", "Who can enter", "How to enter", "Entry period", "Winners", "Prize", "Notice", "Your email", "Sponsor"]);
    expect(designVoteClosesLabel()).toBe("11:59 PM Central Time on Friday, January 8, 2027");
    expect(DESIGN_VOTE_RULES[3].paragraphs).toEqual(["From the day the vote opens until 11:59 PM Central Time on Friday, January 8, 2027."]);
    expect(DESIGN_VOTE_RULES[8].paragraphs).toEqual([`${DESIGN_VOTE_SPONSOR}.`]);
    expect(DESIGN_VOTE_SPONSOR).toBe("Rob Booker");
    // The date and the sponsor are not typed out a second time in the file.
    const source = readFileSync(resolve(root, "content/designVoteRules.ts"), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(source.match(/January 8/g) ?? []).toEqual([]);
    expect((source.match(/Rob Booker/g) ?? []).length).toBe(1);
    expect(designVoteClosesLabel("2027-07-04T23:59:00-05:00")).toBe("11:59 PM Central Time on Sunday, July 4, 2027");
  });

  it("the rules page shows that title, and says Draft only while the rules are not final", () => {
    const page = readFileSync(resolve(root, "app/design-vote/rules/page.tsx"), "utf8");
    expect(page).toContain("{DESIGN_VOTE_RULES_TITLE}");
    expect(page).toContain("const final = designVoteFlags().rulesFinal;");
    expect(page).toMatch(/\{!final && \(\s*<p[^>]*>\s*Draft\./);
  });

  it("cannot be marked final while any PLACEHOLDER text is left", () => {
    const placeholders = DESIGN_VOTE_RULES.flatMap((section) => section.paragraphs).filter((paragraph) => paragraph.includes("PLACEHOLDER"));
    if (DESIGN_VOTE_RULES_FINAL) expect(placeholders, "DESIGN_VOTE_RULES_FINAL is true but these are still placeholders").toEqual([]);
    expect(DESIGN_VOTE_RULES_FINAL).toBe(true);
  });

  it("the prize line says what Rob asked for", () => {
    expect(DESIGN_VOTE_PRIZE_LINE).toBe("Want to be in the draw? Two voters will each win a library of trading books worth $150.");
  });
});

const walkAll = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((item) => (item.isDirectory() ? walkAll(`${dir}/${item.name}`) : [`${dir}/${item.name}`]));

describe("design vote copy", () => {
  it("has no em or en dashes in anything a visitor reads", () => {
    const walk = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((item) => (item.isDirectory() ? walk(`${dir}/${item.name}`) : [`${dir}/${item.name}`]));
    const files = ["content/designVote.ts", "content/designVoteRules.ts", ...["components/designVote", "app/design-vote", "app/api/design-vote", "app/chat/design-vote", "app/api/chat/design-vote", "lib/designVote"].flatMap(walk)];
    expect(files.length).toBeGreaterThan(25);
    for (const file of files) expect(readFileSync(resolve(root, file), "utf8"), file).not.toMatch(/\u2014|\u2013/);
  });

  it("says what Rob asked for at the top, and calls it the Booker App, never the chat", () => {
    const screen = readFileSync(resolve(root, "components/designVote/DesignVote.tsx"), "utf8");
    expect(screen).toContain("We are redesigning the Booker App. Help us pick the look. Two designs at a time, choose the one you like better. There are three screens with nine quick picks each, about five minutes in all.");
    for (const file of ["components/designVote", "app/design-vote"].flatMap(walkAll)) {
      const shown = readFileSync(resolve(root, file), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "").replace(/^import .*$/gm, "").replace(/["'`]\/(api\/)?chat[^"'`]*["'`]/g, "");
      expect(shown, file).not.toMatch(/\bthe chat\b/i);
    }
  });

  it("the offer card: a picture and one solid button at the top, no hurry and nothing called live", () => {
    const page = readFileSync(resolve(root, "components/designVote/Finished.tsx"), "utf8");
    expect(page).toContain("<h2>Join the Booker Stock Club and get the Booker App for $1</h2>");
    expect(page).toContain("<p>It is $1, one time. No monthly fees and no renewal. Watch the video to see what is inside.</p>");
    expect(page).toContain("Watch the free video");
    expect(page).toContain("href={state.offer.href}");
    const card = page.slice(page.indexOf("{state.offer && ("), page.indexOf("</aside>"));
    expect(card.length).toBeGreaterThan(200);
    expect(card).toContain("className={styles.choose}");
    expect(card).not.toMatch(/\blive\b|countdown|hurry|only \d|left|ends|expires|limited|last chance|today|now\b/i);
    expect((card.match(/<a /g) ?? []).length + (card.match(/<button/g) ?? []).length).toBe(1);
    // It comes right after the thank you, above the pages of results, where nobody has to look for it.
    expect(page.indexOf("Thank you. Your votes are in.")).toBeLessThan(page.indexOf("{state.offer && ("));
    for (const later of ["className={styles.favourites}", "<EveryoneVoted", "<DrawForm"]) expect(page.indexOf(later)).toBeGreaterThan(page.indexOf("{state.offer && ("));
    // And the voting screen itself never has it.
    expect(readFileSync(resolve(root, "components/designVote/DesignVote.tsx"), "utf8")).not.toMatch(/state\.offer|data-offer|Watch the free video/);
  });
});
