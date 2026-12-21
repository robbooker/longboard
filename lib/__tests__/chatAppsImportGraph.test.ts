import { describe, expect, it } from "vitest";
import { createGraph } from "../../scripts/desk-wall/graph.mjs";

// The Apps list (lib/chatApps.server.ts) answers "which apps may this member open?" on every chat
// load, and the Trading Desk and Reader tests bundle it. It must stay small: on 21 Dec a three-line
// Superstar Shorts rule pulled Stock Club's server code (and Polygon, which starts child processes)
// in under it, and a Stock Club change broke the Trading Desk test. This walks what it loads at
// run time (type-only imports load nothing) and fails if any of that comes back.

const graph = createGraph(process.cwd());
const START = "lib/chatApps.server.ts";
const reached: Map<string, string | null> = graph.reach(START, { runtimeOnly: true });
const ids = [...reached.keys()];
const files = ids.filter((id) => !id.startsWith("pkg:") && !id.startsWith("node:"));
const chainTo = (id: string) => graph.chain(reached, id).join(" > ");

function expectNone(found: string[]) {
  expect(found.map(chainTo)).toEqual([]);
}

describe("what lib/chatApps.server.ts loads", () => {
  it("is read properly: the walk finds its direct imports", () => {
    expect(files).toContain("lib/chatApps.ts");
    expect(files).toContain("lib/superstarShortsAccess.ts");
    expect(files).toContain("lib/tradingDeskAccess.ts");
    expect(files).toContain("lib/crosswordAccess.ts");
    for (const found of graph.imports(START)) expect(found.problem, `${found.spec}`).toBeUndefined();
  });

  it("no Stock Club or Superstar Shorts server file", () => {
    expectNone(files.filter((file) => /^lib\/(stockClub(Server|ReportHook)|superstarShortsServer|chatClub[A-Za-z]*)\.ts$/.test(file) || file.startsWith("lib/club/")));
    expectNone(files.filter((file) => /Server\.tsx?$/.test(file) && /stockClub|superstar|club/i.test(file)));
  });

  it("no Polygon client and no child processes", () => {
    expectNone(files.filter((file) => file.startsWith("lib/morning-email/") || file.startsWith("lib/morning-report/")));
    expectNone(ids.filter((id) => id === "node:child_process" || id.startsWith("node:child_process/")));
  });

  it("no TradeZero signing code: the desk's access rules load no node:crypto", () => {
    expectNone(files.filter((file) => file === "lib/tradeZeroConnect.ts"));
    const desk: Map<string, string | null> = graph.reach("lib/tradingDeskAccess.ts", { runtimeOnly: true });
    expect([...desk.keys()].filter((id) => id.startsWith("node:crypto")).map((id) => graph.chain(desk, id).join(" > "))).toEqual([]);
    // Nor does any other desk file ride along with the access rules.
    expectNone(files.filter((file) => /^lib\/(tradeZero|tradingDesk)/.test(file) && file !== "lib/tradingDeskAccess.ts"));
  });

  it("no Ably server client", () => {
    expectNone(ids.filter((id) => id.startsWith("pkg:@ably/") || id === "pkg:ably"));
    expectNone(files.filter((file) => file === "lib/chatRealtimePublish.ts"));
  });

  it("stays small", () => {
    // 18 files on the day this was written (39 before the access rules were moved out).
    expect(files.length, files.join("\n")).toBeLessThanOrEqual(22);
  });
});

describe("the access rules import nothing heavy", () => {
  it("lib/superstarShortsAccess.ts imports only the Crossword rule and a type", () => {
    const found = graph.imports("lib/superstarShortsAccess.ts");
    expect(found.filter((f: { typeOnly: boolean }) => !f.typeOnly).map((f: { target: string }) => f.target)).toEqual(["lib/crosswordAccess.ts"]);
  });

  it("lib/tradingDeskAccess.ts imports only sign-in and membership rules", () => {
    const found = graph.imports("lib/tradingDeskAccess.ts");
    expect(found.map((f: { target: string }) => f.target).sort()).toEqual(["lib/chatAccess.ts", "lib/chatOwner.ts", "lib/memberAccess.ts", "lib/members/upgrade.ts"]);
  });
});
