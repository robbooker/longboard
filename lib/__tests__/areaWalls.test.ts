import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { closeSync, openSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { checkAreaWalls, formatMap, formatReport } from "../../scripts/area-walls/check.mjs";
import { browserTestsFor, testAreas, unitTestsFor } from "../../scripts/area-walls/test-area.mjs";
import { createGraph, matcher } from "../../scripts/desk-wall/graph.mjs";
import { TESTS } from "../../scripts/tests/browser-manifest.mjs";

// The chat area walls (scripts/area-walls/check.mjs), tried on small made-up repos the way
// deskWall.test.ts does: a folder per case in a temp folder, each with a few files and its own
// area file. The last tests run the real areas against this repo.

type Files = Record<string, string>;
type Problem = { rule: string; area: string | null; title: string; lines: string[]; fix: string };
type Entry = Record<string, unknown>;
type Area = { id: string; name: string; files: string[]; public: Entry[]; allowed: Entry[] };

const made: string[] = [];
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const TSCONFIG = JSON.stringify({ compilerOptions: { moduleResolution: "bundler", module: "esnext", jsx: "preserve", paths: { "@/*": ["./*"] } } });

/** The clean fixture: five small areas, each with a public file, and two old crossings on lists. */
const CLEAN: Files = {
  "tsconfig.json": TSCONFIG,
  "lib/shared.ts": `export const shared = 1;\n`,
  "components/chat/Shell.tsx": [
    `import { GAINERS } from "@/lib/chatGainersFacts";`,
    `import { CLUB } from "@/lib/stockClub";`,
    `import type { Dm } from "@/lib/chatDirectMessages";`,
    `import { isTvHost } from "@/lib/tv/host";`,
    `const Inbox = () => import("./DirectInbox");`,
    `export const shell = [GAINERS, CLUB, isTvHost, Inbox] as unknown as Dm[];`,
    ``,
  ].join("\n"),
  "lib/chatGainersFacts.ts": `import { shared } from "./shared";\nexport const GAINERS = shared;\n`,
  "lib/chatGainersQuotes.ts": `import { GAINERS } from "./chatGainersFacts";\nexport const quotes = () => GAINERS;\n`,
  "lib/stockClub.ts": `import { GAINERS } from "@/lib/chatGainersFacts";\nexport const CLUB = GAINERS;\n`,
  "lib/stockClubServer.ts": `import { CLUB } from "./stockClub";\nimport { quotes } from "./chatGainersQuotes";\nexport const tick = () => [CLUB, quotes()];\n`,
  "lib/chatDirectMessages.ts": `export type Dm = { id: string };\n`,
  "lib/chatDmCache.ts": `import type { Dm } from "./chatDirectMessages";\nexport const cache: Dm[] = [];\n`,
  "components/chat/DirectInbox.tsx": `import { cache } from "@/lib/chatDmCache";\nexport default () => cache;\n`,
  "lib/tv/host.ts": `export const isTvHost = () => false;\n`,
  "lib/tv/episodes.ts": `export const episodes = [];\n`,
  // Membership and Billing: one doorway (memberAccess), the Stripe files behind it, one old crossing (the mailer).
  "lib/memberAccess.ts": `export const hasKey = (keys: string[], key: string) => keys.includes(key);\n`,
  "lib/members/stripeEvents.ts": `import { hasKey } from "@/lib/memberAccess";\nexport const onPaid = () => hasKey([], "club-room");\n`,
  "lib/members/welcome.ts": `export const resendMailer = async () => ({ ok: true });\n`,
  "app/api/stripe/webhook/route.ts": `import { onPaid } from "@/lib/members/stripeEvents";\nexport const POST = () => onPaid();\n`,
  "lib/chatAccess.ts": `import { hasKey } from "@/lib/memberAccess";\nexport const canEnter = (keys: string[]) => hasKey(keys, "club-room");\n`,
  "lib/webinarMail.ts": `import { resendMailer } from "@/lib/members/welcome";\nexport const send = resendMailer;\n`,
};

const CONFIG = {
  scan: ["app", "components", "content", "lib", "scripts", "types"],
  ignore: ["**/__tests__/**"],
  areas: [
    {
      id: "gainers",
      name: "Gainers",
      files: ["lib/chatGainers**", "components/chat/ChatGainers**", "app/api/chat/gainers/**"],
      public: [{ file: "lib/chatGainersFacts.ts", offers: "Shapes and labels." }],
      allowed: [{ from: "lib/stockClubServer.ts", mayImport: ["lib/chatGainersQuotes.ts"], reason: "The club reads prices. To untangle: a shared quotes file." }],
    },
    { id: "club", name: "Booker Stock Club", files: ["lib/stockClub**", "components/chat/StockClub**"], public: [{ file: "lib/stockClub.ts", offers: "The club's names." }], allowed: [] },
    {
      id: "dms",
      name: "DMs",
      files: ["lib/chatDirectMessages**", "lib/chatDm**", "components/chat/Direct**"],
      public: [
        { file: "lib/chatDirectMessages.ts", offers: "The shape of a DM." },
        { file: "components/chat/DirectInbox.tsx", offers: "The inbox page.", onlyFrom: ["components/chat/Shell.tsx"] },
      ],
      allowed: [],
    },
    { id: "tv", name: "TV", files: ["lib/tv/**", "app/tv/**", "components/tv/**"], public: [{ file: "lib/tv/host.ts", offers: "Is this the TV site?" }], allowed: [] },
    {
      id: "billing",
      name: "Membership and Billing",
      files: ["lib/members/**", "lib/memberAccess.ts", "components/members/**", "app/api/stripe/**", "app/api/members/**"],
      public: [{ file: "lib/memberAccess.ts", offers: "What has this member bought? Read only." }],
      allowed: [{ from: "lib/webinarMail.ts", mayImport: ["lib/members/welcome.ts"], reason: "Webinar mail uses the members' mailer. To untangle: a shared mail file." }],
    },
  ] as Area[],
};

function fixture(changes: Files = {}): string {
  const root = mkdtempSync(join(tmpdir(), "area-walls-"));
  made.push(root);
  for (const [file, text] of Object.entries({ ...CLEAN, ...changes })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

/** The fixture's areas, with one area's lists changed. */
function withArea(id: string, change: Partial<Area>) {
  return { ...CONFIG, areas: CONFIG.areas.map((area) => (area.id === id ? { ...area, ...change } : area)) };
}

function run(changes: Files = {}, config: typeof CONFIG = CONFIG) {
  const result = checkAreaWalls({ root: fixture(changes), config });
  return { ...result, problems: result.problems as Problem[], text: formatReport(result) };
}

describe("area walls: clean case", () => {
  it("passes when every crossing uses a public file or is on an allowed list", () => {
    const result = run();
    expect(result.problems).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.stats).toMatchObject({ areas: 5, areaFiles: 13, allowed: 2 });
    expect(result.text).toMatch(/^Chat area walls: OK\. 5 areas/);
    expect(result.areas.map((area: { id: string; files: string[] }) => `${area.id}:${area.files.length}`)).toEqual(["gainers:2", "club:2", "dms:3", "tv:2", "billing:4"]);
  });

  it("leaves test files out, and lets files inside one area import each other", () => {
    const result = run({
      "lib/__tests__/quotes.test.ts": `import { quotes } from "@/lib/chatGainersQuotes";\nquotes();\n`,
      "lib/tv/hero.ts": `import { episodes } from "./episodes";\nexport const hero = episodes[0];\n`,
    });
    expect(result.ok).toBe(true);
  });

  it("lets every area use shared code and npm packages freely", () => {
    const result = run({ "lib/tv/episodes.ts": `import { z } from "zod";\nimport { shared } from "@/lib/shared";\nexport const episodes = [z, shared];\n` });
    expect(result.ok).toBe(true);
  });

  it("prints the map of each area: its files, public files with who uses them, and allowed crossings", () => {
    const text = formatMap(run());
    expect(text).toContain("Gainers (gainers): 2 files");
    expect(text).toContain("lib/chatGainersFacts.ts: Shapes and labels.");
    expect(text).toContain("used by components/chat/Shell.tsx, lib/stockClub.ts");
    expect(text).toContain("lib/stockClubServer.ts > lib/chatGainersQuotes.ts: The club reads prices.");
  });
});

describe("a new import into an area's inner files fails, in every area", () => {
  const cases: Array<[string, string, string, string, string, string]> = [
    ["Gainers", "lib/toasts.ts", "@/lib/chatGainersQuotes", "lib/chatGainersQuotes.ts", "lib/chatGainersFacts.ts", "gainers"],
    ["Booker Stock Club", "lib/toasts.ts", "@/lib/stockClubServer", "lib/stockClubServer.ts", "lib/stockClub.ts", "club"],
    ["DMs", "lib/toasts.ts", "@/lib/chatDmCache", "lib/chatDmCache.ts", "lib/chatDirectMessages.ts", "dms"],
    ["TV", "lib/toasts.ts", "@/lib/tv/episodes", "lib/tv/episodes.ts", "lib/tv/host.ts", "tv"],
    ["Membership and Billing", "lib/toasts.ts", "@/lib/members/stripeEvents", "lib/members/stripeEvents.ts", "lib/memberAccess.ts", "billing"],
  ];
  for (const [name, from, spec, target, front, id] of cases) {
    it(`${name}: names the file, the area and what to do instead`, () => {
      const result = run({ [from]: `import * as inner from "${spec}";\nexport const t = inner;\n` });
      expect(result.ok).toBe(false);
      expect(result.problems.map((p) => `${p.rule}:${p.area}`)).toEqual([`crossing:${id}`]);
      expect(result.problems[0].title).toBe(`A file outside ${name} reaches into it.`);
      expect(result.text).toContain(`${from}:1 imports ${target} (import).`);
      expect(result.text).toContain(`${target} is inside the ${name} area and is not one of its public files.`);
      expect(result.text).toContain(`How to fix: Use what ${name} already offers through its public files (${front}`);
      expect(result.text).toContain(`"allowed" for "${id}" in scripts/area-walls/areas.json`);
    });
  }

  it("says which area the importing file belongs to when one area reaches into another", () => {
    const result = run({ "lib/tv/episodes.ts": `import { tick } from "@/lib/stockClubServer";\nexport const episodes = [tick];\n` });
    expect(result.problems.map((p) => p.title)).toEqual(["A TV file reaches into Booker Stock Club."]);
    expect(result.text).toContain("A later change inside Booker Stock Club could then break TV without anyone noticing.");
  });

  it("an allowed crossing covers only its own file and target", () => {
    const result = run({ "lib/stockClub.ts": `import { GAINERS } from "@/lib/chatGainersFacts";\nimport { quotes } from "./chatGainersQuotes";\nexport const CLUB = [GAINERS, quotes];\n` });
    expect(result.problems.map((p) => p.rule)).toEqual(["crossing"]);
    expect(result.text).toContain("lib/stockClub.ts:2 imports lib/chatGainersQuotes.ts (import).");
  });

  it("sees a re-export, a type-only import and a literal dynamic import", () => {
    const result = run({
      "lib/index.ts": `export * from "./chatDmCache";\n`,
      "lib/types.ts": `import type { cache } from "@/lib/chatDmCache";\nexport type T = typeof cache;\n`,
      "components/Page.tsx": `export const load = () => import("@/lib/chatDmCache");\n`,
    });
    expect(result.problems.map((p) => p.rule)).toEqual(["crossing", "crossing", "crossing"]);
    expect(result.text).toContain("lib/index.ts:1 imports lib/chatDmCache.ts (re-export).");
    expect(result.text).toContain("lib/types.ts:1 imports lib/chatDmCache.ts (import, type only).");
    expect(result.text).toContain("components/Page.tsx:1 imports lib/chatDmCache.ts (dynamic import).");
  });

  it("a public file named for certain importers is closed to everyone else", () => {
    const result = run({ "components/chat/Other.tsx": `export const open = () => import("./DirectInbox");\n` });
    expect(result.problems.map((p) => p.rule)).toEqual(["crossing"]);
    expect(result.text).toContain("components/chat/DirectInbox.tsx is a public file of DMs, but only for: components/chat/Shell.tsx.");
    expect(result.problems[0].fix).toContain("(lib/chatDirectMessages.ts)");
  });
});

describe("Membership and Billing: one doorway, everything else private", () => {
  it("another area may not import the Stripe files, the webhook route or the member emails", () => {
    const result = run({
      "lib/stockClubServer.ts": `import { CLUB } from "./stockClub";\nimport { quotes } from "./chatGainersQuotes";\nimport { onPaid } from "@/lib/members/stripeEvents";\nexport const tick = () => [CLUB, quotes(), onPaid];\n`,
      "lib/chatGainersQuotes.ts": `import { GAINERS } from "./chatGainersFacts";\nimport { POST } from "@/app/api/stripe/webhook/route";\nexport const quotes = () => [GAINERS, POST];\n`,
      "lib/tv/episodes.ts": `import type { resendMailer } from "@/lib/members/welcome";\nexport const episodes: Array<typeof resendMailer> = [];\n`,
    });
    expect(result.problems.map((p) => `${p.rule}:${p.area}`)).toEqual(["crossing:billing", "crossing:billing", "crossing:billing"]);
    expect(result.problems.map((p) => p.title).sort()).toEqual(["A Booker Stock Club file reaches into Membership and Billing.", "A Gainers file reaches into Membership and Billing.", "A TV file reaches into Membership and Billing."]);
    expect(result.text).toContain("lib/stockClubServer.ts:3 imports lib/members/stripeEvents.ts (import).");
    expect(result.text).toContain("lib/chatGainersQuotes.ts:2 imports app/api/stripe/webhook/route.ts (import).");
    expect(result.text).toContain("lib/tv/episodes.ts:1 imports lib/members/welcome.ts (import, type only).");
    expect(result.text).toContain("How to fix: Use what Membership and Billing already offers through its public files (lib/memberAccess.ts)");
  });

  it("every area, and shared code, may ask the doorway what a member has bought", () => {
    const result = run({
      "lib/chatGainersQuotes.ts": `import { GAINERS } from "./chatGainersFacts";\nimport { hasKey } from "@/lib/memberAccess";\nexport const quotes = () => [GAINERS, hasKey];\n`,
      "lib/tv/episodes.ts": `import { hasKey } from "@/lib/memberAccess";\nexport const episodes = [hasKey];\n`,
      "lib/chatDmCache.ts": `import type { Dm } from "./chatDirectMessages";\nimport { hasKey } from "@/lib/memberAccess";\nexport const cache: Dm[] = hasKey([], "x") ? [] : [];\n`,
    });
    expect(result.problems).toEqual([]);
    const billing = result.areas.find((area: { id: string }) => area.id === "billing");
    expect(billing.public[0].usedBy).toEqual(["lib/chatAccess.ts", "lib/chatDmCache.ts", "lib/chatGainersQuotes.ts", "lib/tv/episodes.ts"]);
  });

  it("billing files may not reach into another area's inner files either", () => {
    const result = run({ "lib/members/stripeEvents.ts": `import { hasKey } from "@/lib/memberAccess";\nimport { cache } from "@/lib/chatDmCache";\nimport { tick } from "@/lib/stockClubServer";\nexport const onPaid = () => [hasKey, cache, tick];\n` });
    expect(result.problems.map((p) => p.title)).toEqual(["A Membership and Billing file reaches into DMs.", "A Membership and Billing file reaches into Booker Stock Club."]);
    // Another area's public file is open to billing like to anyone else.
    expect(run({ "lib/members/stripeEvents.ts": `import { hasKey } from "@/lib/memberAccess";\nimport { CLUB } from "@/lib/stockClub";\nexport const onPaid = () => [hasKey, CLUB];\n` }).ok).toBe(true);
  });

  it("an old crossing passes only while it is on the allowed list, with its reason", () => {
    const clean = run();
    expect(clean.ok).toBe(true);
    expect(formatMap(clean)).toContain("lib/webinarMail.ts > lib/members/welcome.ts: Webinar mail uses the members' mailer. To untangle: a shared mail file.");
    const unlisted = run({}, withArea("billing", { allowed: [] }));
    expect(unlisted.problems.map((p) => `${p.rule}:${p.area}`)).toEqual(["crossing:billing"]);
    expect(unlisted.text).toContain("lib/webinarMail.ts:1 imports lib/members/welcome.ts (import).");
    const noReason = run({}, withArea("billing", { allowed: [{ from: "lib/webinarMail.ts", mayImport: ["lib/members/welcome.ts"], reason: " " }] }));
    expect(noReason.problems.map((p) => p.rule)).toEqual(["config"]);
    expect(noReason.text).toContain('areas[4] (billing) allowed[0] (lib/webinarMail.ts): "reason" is missing');
  });

  it("the allowed crossing covers one importer and one file: not another importer, not another billing file", () => {
    const other = run({ "lib/otherMail.ts": `import { resendMailer } from "@/lib/members/welcome";\nexport const send = resendMailer;\n` });
    expect(other.problems.map((p) => p.lines[0])).toEqual(["lib/otherMail.ts:1 imports lib/members/welcome.ts (import)."]);
    const wider = run({ "lib/webinarMail.ts": `import { resendMailer } from "@/lib/members/welcome";\nimport { onPaid } from "@/lib/members/stripeEvents";\nexport const send = [resendMailer, onPaid];\n` });
    expect(wider.problems.map((p) => p.lines[0])).toEqual(["lib/webinarMail.ts:2 imports lib/members/stripeEvents.ts (import)."]);
  });

  it("fails once an allowed crossing is untangled, until it is taken off the list", () => {
    const result = run({ "lib/webinarMail.ts": `export const send = async () => ({ ok: true });\n` });
    expect(result.problems.map((p) => `${p.rule}:${p.area}`)).toEqual(["stale:billing"]);
    expect(result.text).toContain("lib/webinarMail.ts no longer imports lib/members/welcome.ts.");
    expect(result.text).toContain('remove it from "allowed" for "billing"');
  });

  it("a new Stripe route or members file is behind the wall the day it is added", () => {
    const result = run({
      "app/api/stripe/refund/route.ts": `export const POST = () => 1;\n`,
      "lib/members/prices.ts": `export const PRICE = 1;\n`,
      "app/home/page.tsx": `import { POST } from "@/app/api/stripe/refund/route";\nimport { PRICE } from "@/lib/members/prices";\nexport default () => [POST, PRICE];\n`,
    });
    expect(result.problems.map((p) => `${p.rule}:${p.area}`)).toEqual(["crossing:billing", "crossing:billing"]);
    expect(result.areas[4].files).toEqual(expect.arrayContaining(["app/api/stripe/refund/route.ts", "lib/members/prices.ts"]));
  });
});

describe("new files are guarded from the day they are added", () => {
  it("a new file with an area's name prefix, of any type, is inside the wall", () => {
    const result = run({
      "lib/chatGainersNewThing.mjs": `export const thing = 1;\n`,
      "lib/toasts.ts": `import { thing } from "./chatGainersNewThing.mjs";\nexport const t = thing;\n`,
    });
    expect(result.problems.map((p) => `${p.rule}:${p.area}`)).toEqual(["crossing:gainers"]);
    expect(result.areas[0].files).toContain("lib/chatGainersNewThing.mjs");
  });

  it("a new file in a new folder under an area's folder is inside the wall", () => {
    const result = run({
      "app/tv/series/[slug]/data.ts": `export const data = 1;\n`,
      "app/home/page.tsx": `import { data } from "../tv/series/[slug]/data";\nexport default () => data;\n`,
    });
    expect(result.problems.map((p) => `${p.rule}:${p.area}`)).toEqual(["crossing:tv"]);
    expect(result.text).toContain("app/home/page.tsx:1 imports app/tv/series/[slug]/data.ts (import).");
  });

  it("a new area file may not reach into another area either", () => {
    const result = run({ "app/api/chat/gainers/new/route.ts": `import { cache } from "@/lib/chatDmCache";\nexport const GET = () => cache;\n` });
    expect(result.problems.map((p) => p.title)).toEqual(["A Gainers file reaches into DMs."]);
  });
});

describe("content and types are read too", () => {
  it("a file there cannot be used to pass an area's inner file along", () => {
    const result = run({
      "content/offerCopy.ts": `export { cache } from "@/lib/chatDmCache";\n`,
      "types/index.ts": `export type { episodes } from "../lib/tv/episodes";\n`,
    });
    expect(result.problems.map((p) => `${p.rule}:${p.area}`)).toEqual(["crossing:dms", "crossing:tv"]);
    expect(result.text).toContain("content/offerCopy.ts:1 imports lib/chatDmCache.ts (re-export).");
    expect(result.text).toContain("types/index.ts:1 imports lib/tv/episodes.ts (re-export, type only).");
  });
});

describe("the lists cannot rot", () => {
  it("fails on an allowed crossing that is no longer used", () => {
    const result = run({ "lib/stockClubServer.ts": `import { CLUB } from "./stockClub";\nexport const tick = () => [CLUB];\n` });
    expect(result.problems.map((p) => `${p.rule}:${p.area}`)).toEqual(["stale:gainers"]);
    expect(result.text).toContain("lib/stockClubServer.ts no longer imports lib/chatGainersQuotes.ts.");
    expect(result.text).toContain('remove it from "allowed" for "gainers"');
  });

  it("fails on an allowed crossing whose file has since become public", () => {
    const config = withArea("gainers", { public: [...CONFIG.areas[0].public, { file: "lib/chatGainersQuotes.ts", offers: "Prices." }] });
    const result = run({}, config);
    expect(result.problems.map((p) => p.rule)).toEqual(["stale"]);
    expect(result.text).toContain("lib/chatGainersQuotes.ts is a public file of Gainers, so lib/stockClubServer.ts needs no permission to import it.");
  });

  it("fails on a public file nobody outside uses any more, so the public surface stays small", () => {
    const result = run({ "components/chat/Shell.tsx": CLEAN["components/chat/Shell.tsx"].replace(`import { isTvHost } from "@/lib/tv/host";`, `const isTvHost = 0;`) });
    expect(result.problems.map((p) => `${p.rule}:${p.area}`)).toEqual(["stale:tv"]);
    expect(result.text).toContain("Nothing outside TV imports lib/tv/host.ts any more.");
  });

  it("fails on a named importer that no longer imports its public file", () => {
    const named = (onlyFrom: string[]) => withArea("dms", { public: [CONFIG.areas[2].public[0], { file: "components/chat/DirectInbox.tsx", offers: "The inbox page.", onlyFrom }] });
    const result = run({}, named(["components/chat/Shell.tsx", "components/chat/Quad.tsx"]));
    expect(result.problems.map((p) => `${p.rule}:${p.area}`)).toEqual(["stale:dms"]);
    expect(result.problems[0].title).toBe("A public file names an importer that no longer uses it.");
    expect(result.text).toContain("components/chat/Quad.tsx no longer imports components/chat/DirectInbox.tsx.");
    expect(result.text).toContain('Good news: remove it from "onlyFrom" of components/chat/DirectInbox.tsx');
    // A pattern is in use while any file it matches still imports the public file.
    expect(run({}, named(["components/chat/S*.tsx"])).ok).toBe(true);
  });

  it("fails on a public file that is gone or sits outside its area", () => {
    const gone = run({}, withArea("tv", { public: [...CONFIG.areas[3].public, { file: "lib/tv/gone.ts", offers: "Nothing." }] }));
    expect(gone.problems.map((p) => p.rule)).toEqual(["stale"]);
    expect(gone.text).toContain("lib/tv/gone.ts is listed as a public file of TV, but no such file exists.");
    const outside = run({}, withArea("tv", { public: [...CONFIG.areas[3].public, { file: "lib/shared.ts", offers: "Nothing." }] }));
    expect(outside.text).toContain("lib/shared.ts is listed as a public file of TV, but it is not one of TV's files.");
  });
});

describe("imports the check cannot follow, and the area file itself", () => {
  it("fails on a computed import in an area file, and leaves one outside every area alone", () => {
    const inside = run({ "lib/tv/episodes.ts": `export const episodes = (name: string) => import(name);\n` });
    expect(inside.problems.map((p) => `${p.rule}:${p.area}`)).toEqual(["unfollowable:tv"]);
    expect(inside.text).toContain("lib/tv/episodes.ts:1 builds its import path while running (dynamic import).");
    expect(run({ "lib/shared.ts": `export const shared = (name: string) => import(name);\n` }).ok).toBe(true);
  });

  it("fails on an area import that points at no file", () => {
    const result = run({ "lib/chatDmCache.ts": `import { gone } from "./chatDmGone";\nexport const cache = [gone];\n` });
    expect(result.problems.map((p) => p.rule)).toEqual(["unfollowable"]);
    expect(result.text).toContain('imports "./chatDmGone", which points at no file');
  });

  it("every allowed crossing needs a reason, and every public file a line on what it offers", () => {
    const config = withArea("gainers", {
      public: [{ file: "lib/chatGainersFacts.ts", offers: "" }],
      allowed: [{ from: "lib/stockClubServer.ts", mayImport: ["lib/chatGainersQuotes.ts"] }],
    });
    const result = run({}, config);
    expect(result.problems.map((p) => p.rule)).toEqual(["config", "config"]);
    expect(result.text).toContain('"offers" is missing');
    expect(result.text).toContain('"reason" is missing');
  });

  it("fails when one file would belong to two areas", () => {
    const result = run({}, withArea("club", { files: ["lib/stockClub**", "lib/tv/episodes.ts"] }));
    expect(result.problems.map((p) => p.title)).toEqual(["A file belongs to two areas."]);
    expect(result.text).toContain("lib/tv/episodes.ts matches the file lists of Booker Stock Club and TV.");
  });
});

// Reading the whole repo takes a few seconds on a CI runner (see deskWall.test.ts).
describe("the real repo", { timeout: 30_000 }, () => {
  const root = process.cwd();
  const config = JSON.parse(readFileSync(resolve(root, "scripts/area-walls/areas.json"), "utf8"));
  const deskRules = JSON.parse(readFileSync(resolve(root, "scripts/desk-wall/rules.json"), "utf8"));

  it("reads content and types as well as the app's code", () => {
    for (const folder of ["app", "components", "content", "lib", "scripts", "types", "middleware.ts"]) expect(config.scan).toContain(folder);
  });

  it("passes its own walls, quickly", () => {
    const result = checkAreaWalls({ root, config });
    expect(formatReport(result)).toMatch(/^Chat area walls: OK\./);
    expect(result.stats.ms).toBeLessThan(10_000);
  });

  it("has the thirty-three areas, each with files, public files and a reason on every allowed crossing", () => {
    const result = checkAreaWalls({ root, config });
    expect(result.areas.map((area: { id: string }) => area.id)).toEqual(["security-checks", "rockwell-journal", "looks", "juniper", "gainers", "club", "dms", "tv", "billing", "webinar", "calendar", "reader", "tasks", "live-chart", "search", "whatsnew", "studio", "push", "games", "ssnews", "insights", "runner", "helper", "features", "deskstrip", "polls", "news", "clarity", "radio", "bell", "designvote", "goalgrid", "tour", "pairs"]);
    // The fewest public files each area may have. Membership and Billing has one doorway on purpose (the next test);
    // Search has one page; nothing outside imports What's New at all; Runner Risk Watch offers the chat one wording file.
    // Tasks has one: who may open it. Its own list is on no page now (the Tasks card shows the owner's task site).
    // Webinar Sign-up is no longer named here: it has two public files now (the email frame, the quiet-hours rule).
    // Desk Strip has none: it is a page of its own that nothing else imports. Radio has one: its control.
    // Design Vote has none, like Desk Strip: its own pages, and its content file (the style names) is for nobody else.
    // The Goal Grid has one: who may open it, asked by the chat page to show or hide the link.
    const fewestPublic: Record<string, number> = { "rockwell-journal": 1, billing: 1, search: 1, tasks: 1, whatsnew: 0, runner: 1, deskstrip: 0, radio: 1, designvote: 0, goalgrid: 1, tour: 3, pairs: 0 };
    // The fewest files each area may hold, so a renamed folder or a wiped list cannot quietly empty an area.
    // Fifteen by default; the small areas are named with their real sizes (Phone Notifications 13, Short Selling
    // News 12, AI Insights 8, Runner Risk Watch 8, the Helper 12, Feature Requests 10 and Desk Strip 5 are whole features
    // that are simply small). Polls is 5: the route, the card, the rules and two small public files.
    // News is 6: the page, the route, the headline rules, the two readers and the Producer's small public file.
    // Clarity is 10: three routes, the review, dictation, the hook, the DM screen's public file and three lib files.
    // Radio is 8: three routes, the control, the browser player and three lib files.
    // The Goal Grid is 14: the page, two routes, five page files and six lib files.
    // The Live Chart is 8: two routes, the screen and its styles, and four lib files.
    // Juniper is 5: the bar, the icons, the room row, and its two public files.
    const fewestFiles: Record<string, number> = { "security-checks": 4, "rockwell-journal": 15, looks: 3, juniper: 6, tour: 6, pairs: 8, "live-chart": 8, goalgrid: 14, tasks: 14, search: 6, whatsnew: 5, push: 13, ssnews: 12, insights: 8, runner: 8, helper: 12, features: 10, deskstrip: 5, polls: 5, news: 6, clarity: 10, radio: 8 };
    for (const area of result.areas) {
      expect(area.files.length, area.id).toBeGreaterThanOrEqual(fewestFiles[area.id] ?? 15);
      expect(area.public.length, area.id).toBeGreaterThanOrEqual(fewestPublic[area.id] ?? 2);
      for (const entry of area.allowed) expect(entry.reason, JSON.stringify(entry)).toBeTruthy();
    }
  });
  it("keeps postcard data, rendering and posting private to the club and scheduling shared", () => {
    const { areas } = checkAreaWalls({ root, config });
    const club = areas.find((area: { id: string }) => area.id === "club");
    for (const file of ["lib/club/postcards/cards.ts", "lib/club/postcards/server.ts", "components/chat/StockClubPostcard.tsx", "app/api/cron/club-postcards/route.ts"]) {
      expect(club.files).toContain(file);
      expect(club.public.map((entry: { file: string }) => entry.file)).not.toContain(file);
    }
    // The import graph scans source, so check the stylesheet with the area's glob matcher.
    const patterns = config.areas.find((area: Area) => area.id === "club").files;
    expect(matcher(patterns)("components/chat/StockClubPostcard.module.css")).toBe(true);
    expect(areas.flatMap((area: { files: string[] }) => area.files)).not.toContain("lib/postcards/schedule.ts");
  });
  it("keeps price alerts and their early styles private to the chat page", () => {
    const chart = checkAreaWalls({ root, config }).areas.find((area: { id: string }) => area.id === "live-chart");
    expect(chart.public.map((entry: { file: string }) => entry.file)).toEqual([
      "components/chat/liveChart/LiveChart.tsx", "components/chat/liveChart/PriceAlerts.tsx", "components/chat/liveChart/LiveChart.module.css",
      "lib/liveChart/access.ts", "lib/liveChart/link.ts",
    ]);
    for (const entry of chart.public.slice(1, 3)) expect(entry.onlyFrom).toEqual(["components/chat/PublicChat.tsx", "components/chat/QuadChat.tsx", "components/chat/SixChat.tsx"]);
  });


  it("Membership and Billing: the Stripe and member files are inside, and the ways in are lib/memberAccess.ts and five named side windows", () => {
    const result = checkAreaWalls({ root, config });
    const billing = result.areas.find((area: { id: string }) => area.id === "billing");
    expect(billing.files).toEqual(
      expect.arrayContaining([
        "app/api/stripe/webhook/route.ts",
        "lib/members/stripeApi.ts",
        "lib/members/stripeEvents.ts",
        "lib/members/memberStore.ts",
        "lib/members/disputes.ts",
        "lib/members/upgrade.ts",
        "lib/members/welcome.ts",
        "lib/members/admin.ts",
        "lib/members/paying.ts",
        "app/api/admin/members/paying/route.ts",
        "app/admin/members/paying/page.tsx",
        "lib/memberAccess.ts",
        "app/api/admin/members/entitlements/route.ts",
        "app/chat/upgrade/page.tsx",
        "components/members/ChatUpgrade.tsx",
      ]),
    );
    // Widening the doorway is a decision: it has to be made here as well as in areas.json.
    // unmatchedPurchases.ts: a read-only list of Stripe event ids and times (never who paid), for the watchdog alone.
    // clubPricing.ts: the prices, the payment links and the renewal line, for what the briefing sells once its $1 price has ended.
    // upgradeOffer.ts: the one read-only question about the Inner Circle upgrade, for the chat screen and the alert-trade route.
    // oneTapLinks.ts: a member's one-tap sign-in and unsubscribe links, for the club's Monday reminders alone.
    expect(billing.public.map((entry: { file: string }) => entry.file)).toEqual(["lib/memberAccess.ts", "lib/memberManagerAuth.ts", "lib/members/unmatchedPurchases.ts", "lib/members/clubPricing.ts", "lib/members/upgradeOffer.ts", "lib/members/oneTapLinks.ts"]);
    const onlyFrom = (file: string) => billing.public.find((entry: { file: string }) => entry.file === file).onlyFrom;
    expect(onlyFrom("lib/memberManagerAuth.ts")).toEqual(["app/admin/webinar-registrations/page.tsx"]);
    expect(onlyFrom("lib/members/unmatchedPurchases.ts")).toEqual(["lib/opsWatchdogServer.ts"]);
    expect(onlyFrom("lib/members/clubPricing.ts")).toEqual(["lib/webinar/secondPaycheckMedia.ts"]);
    expect(onlyFrom("lib/members/upgradeOffer.ts")).toEqual(["app/chat/page.tsx", "app/api/trading-desk/tradezero/alert/route.ts"]);
    expect(onlyFrom("lib/members/oneTapLinks.ts")).toEqual(["lib/club/mondayReminderStore.ts"]);
    // Nothing outside may import these, not even by an allowed crossing: the webhook, the Stripe client and event handling,
    // the member store, chargebacks and Member Management; and, now that the last older imports are untangled, the
    // welcome, join and upgrade code.
    const sealed = ["app/api/stripe/webhook/route.ts", "lib/members/stripeApi.ts", "lib/members/stripeEvents.ts", "lib/members/memberStore.ts", "lib/members/disputes.ts", "lib/members/admin.ts", "lib/members/welcome.ts", "lib/members/join.ts", "lib/members/upgrade.ts"];
    expect(billing.allowed.filter((entry: { target: string }) => sealed.includes(entry.target))).toEqual([]);
  });

  it("no area file is also a Trading Desk file: the desk keeps its own, stricter wall", () => {
    const isDesk = matcher(deskRules.deskFiles);
    const result = checkAreaWalls({ root, config });
    expect(result.areas.flatMap((area: { files: string[] }) => area.files).filter(isDesk)).toEqual([]);
  });

  it("the guide lists every allowed crossing under 'To untangle later'", () => {
    const guide = readFileSync(resolve(root, "docs/chat-area-walls.md"), "utf8");
    const later = guide.slice(guide.indexOf("## To untangle later"));
    const result = checkAreaWalls({ root, config });
    const missing = result.areas.flatMap((area: { allowed: Array<{ from: string; target: string }> }) => area.allowed).filter((entry: { from: string; target: string }) => !later.includes(`\`${entry.from}\``) || !later.includes(`\`${entry.target}\``));
    expect(missing).toEqual([]);
  });

  it("the script exits 1 with a plain explanation on a broken wall, and 0 on a clean one", () => {
    const script = resolve(root, "scripts/area-walls/check.mjs");
    const withConfig = (changes: Files) => fixture({ "scripts/area-walls/areas.json": JSON.stringify(CONFIG), ...changes });
    // Capture both streams in the disposable fixture. Some worker environments lose piped output.
    const run = (dir: string) => {
      const out = join(dir, "stdout.log"), err = join(dir, "stderr.log");
      const stdout = openSync(out, "w"), stderr = openSync(err, "w");
      try {
        const { status } = spawnSync(process.execPath, [script, dir], { stdio: ["ignore", stdout, stderr] });
        return { status, stdout: readFileSync(out, "utf8"), stderr: readFileSync(err, "utf8") };
      } finally {
        closeSync(stdout);
        closeSync(stderr);
      }
    };
    const clean = run(withConfig({}));
    expect(clean.status, clean.stderr).toBe(0);
    expect(clean.stdout).toMatch(/^Chat area walls: OK\./);
    const broken = run(withConfig({ "lib/toasts.ts": `import { cache } from "@/lib/chatDmCache";\nexport const t = cache;\n` }));
    expect(broken.status).toBe(1);
    expect(broken.stderr).toContain("Chat area walls: 1 problem.");
    expect(broken.stderr).toContain("A file outside DMs reaches into it.");
    expect(broken.stderr).toContain("How to fix:");
  });
});

describe("tests by area (npm run test:area)", { timeout: 30_000 }, () => {
  const root = process.cwd();
  const areas = testAreas(root);

  it("knows the thirty-three areas and the Trading Desk", () => {
    expect(areas.map((area: { id: string }) => area.id)).toEqual(["security-checks", "rockwell-journal", "looks", "juniper", "gainers", "club", "dms", "tv", "billing", "webinar", "calendar", "reader", "tasks", "live-chart", "search", "whatsnew", "studio", "push", "games", "ssnews", "insights", "runner", "helper", "features", "deskstrip", "polls", "news", "clarity", "radio", "bell", "designvote", "goalgrid", "tour", "pairs", "desk"]);
  });

  it("finds an area's unit tests by what they import", () => {
    // One import graph for every area, as the command line does: a fresh graph per area re-reads the whole repo each time.
    const graph = createGraph(root);
    const of = (id: string): string[] => unitTestsFor(root, areas.find((area: { id: string }) => area.id === id), graph);
    expect(of("tv")).toContain("lib/__tests__/tvHost.test.ts");
    expect(of("desk")).toContain("lib/__tests__/deskWall.test.ts");
    expect(of("billing")).toEqual(expect.arrayContaining(["lib/__tests__/memberStripeWebhook.test.ts", "lib/__tests__/memberDisputes.test.ts", "lib/__tests__/memberUpgrade.test.ts", "lib/__tests__/memberAccess.test.ts"]));
    for (const area of areas) expect(of(area.id).length, area.id).toBeGreaterThan(0);
    expect(of("tv")).not.toContain("lib/__tests__/deskWall.test.ts");
  });

  it("every area tag in the browser test list names a real area, and every area has browser tests", () => {
    const ids = new Set(areas.map((area: { id: string }) => area.id));
    const tags = (TESTS as Array<{ name: string; area?: string | string[] }>).flatMap((test) => [test.area ?? []].flat().map((area) => [test.name, area]));
    expect(tags.filter(([, area]) => !ids.has(area))).toEqual([]);
    for (const id of ids) expect(browserTestsFor(TESTS, id).run.length, id).toBeGreaterThan(0);
    expect(browserTestsFor(TESTS, "tv").run).toEqual(["chat-tv-home", "chat-video-picks"]);
    expect(browserTestsFor(TESTS, "billing").run).toEqual(["chat-member-management", "chat-members-join", "chat-members-welcome", "chat-one-signin", "chat-rockwell-door"]);
  });
});
