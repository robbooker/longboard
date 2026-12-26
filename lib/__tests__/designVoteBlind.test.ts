import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DESIGN_VOTE_ENTRIES } from "@/content/designVote";

// The vote is blind. The code names live in content/designVote.ts, and anything a browser script
// imports ends up in the page. So no file that runs in the browser, and no public page, may import
// that content file; the only way a design reaches the voting page is through publicState
// (lib/designVote/ballot.ts), which hands out an id and a picture, and adds a name only for a voter
// who has finished every screen. (The routes' side of that is tested in designVoteRoutes.test.ts.)
const root = process.cwd();
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const importsOf = (file: string) => [...read(file).matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]);
/** Imports that bring code or data with them (an `import type` line brings nothing into a bundle). */
const valueImportsOf = (file: string) => [...read(file).matchAll(/^import (?!type )[^;]*?from\s+"([^"]+)"/gm)].map((match) => match[1]);
const CONTENT = /content\/designVote(\.ts)?$/;
// Server files that may read the styles: the flags reader, and through it the routes and admin pages.
const SERVER_ONLY = ["@/lib/designVote/flags", "@/lib/designVote/server", "@/lib/designVote/store", "@/lib/designVote/ballot", "@/lib/designVote/results", "@/lib/designVote/bracket", "@/lib/designVote/voter", "@/lib/designVote/draw", "@/lib/designVote/community", "@/lib/designVote/everyone", "@/lib/designVote/insights", "@/lib/designVote/csv"];

describe("design vote: the voting page cannot see style names", () => {
  const components = readdirSync(join(root, "components/designVote")).filter((file) => file.endsWith(".tsx")).map((file) => `components/designVote/${file}`);

  it("every browser component is marked as one, and there is at least the voting screen", () => {
    expect(components).toContain("components/designVote/DesignVote.tsx");
    for (const file of components) expect(read(file).startsWith('"use client";'), file).toBe(true);
  });

  it("no browser component imports the content file, or any server file that could pass it on", () => {
    for (const file of components)
      for (const source of importsOf(file)) {
        expect(CONTENT.test(source), `${file} imports ${source}`).toBe(false);
        // A type may be borrowed from a server file (an `import type` line puts nothing in the page).
        if (SERVER_ONLY.includes(source)) expect(valueImportsOf(file).includes(source), `${file} imports code from ${source}`).toBe(false);
      }
    // Today that is one line: the shape of "How everyone voted".
    expect(components.flatMap((file) => importsOf(file).filter((source) => SERVER_ONLY.includes(source)).map((source) => `${file} ${source}`))).toEqual(["components/designVote/EveryoneVoted.tsx @/lib/designVote/community"]);
    expect(read("components/designVote/EveryoneVoted.tsx")).toContain('import type { CommunityResults } from "@/lib/designVote/community";');
  });

  it("the only code any browser component takes from lib/designVote is nothing at all: types only", () => {
    for (const file of components) expect(valueImportsOf(file).filter((source) => source.includes("lib/designVote")), file).toEqual([]);
  });

  it("the one lib file the voting screen imports holds types only (nothing to bundle)", () => {
    expect(importsOf("components/designVote/DesignVote.tsx").filter((source) => source.includes("designVote/"))).toEqual(["@/lib/designVote/types"]);
    const types = read("lib/designVote/types.ts");
    expect(types).not.toMatch(/^import /m);
    expect(types).not.toMatch(/export (const|function|class|let|var|default)/);
  });

  it("the public pages do not import the content file with the styles", () => {
    for (const file of ["app/design-vote/page.tsx", "app/design-vote/rules/page.tsx", "app/chat/design-vote/page.tsx"]) for (const source of importsOf(file)) expect(CONTENT.test(source), `${file} imports ${source}`).toBe(false);
  });

  it("only the flags reader imports the content file, and only server code imports the flags reader", () => {
    const walk = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((item) => (item.isDirectory() ? (item.name === "__tests__" || item.name === "node_modules" ? [] : walk(`${dir}/${item.name}`)) : /\.(ts|tsx)$/.test(item.name) ? [`${dir}/${item.name}`] : []));
    const all = ["app", "components", "lib"].flatMap(walk);
    expect(all.filter((file) => valueImportsOf(file).some((source) => CONTENT.test(source)))).toEqual(["lib/designVote/flags.ts"]);
    const readers = all.filter((file) => importsOf(file).some((source) => source === "@/lib/designVote/flags" || source === "./flags"));
    for (const file of readers) expect(read(file).startsWith('"use client"'), file).toBe(false);
    expect(readers.sort()).toEqual(["app/api/chat/design-vote/draw/route.ts", "app/api/chat/design-vote/export/route.ts", "app/chat/design-vote/results/page.tsx", "app/design-vote/page.tsx", "app/design-vote/rules/page.tsx", "lib/designVote/everyone.ts", "lib/designVote/server.ts"]);
  });

  it("a name is put into what a voter is sent in two places only, and both first check the voter has finished", () => {
    const ballot = read("lib/designVote/ballot.ts");
    // publicState's finished page: nothing at all unless every screen is done.
    expect(ballot).toMatch(/function finale\(ballot: Ballot, reveal: boolean\)[^{]*\{\s*if \(!ballot\.complete\) return null;/);
    expect((ballot.match(/style: entry\.style/g) ?? []).length).toBe(1);
    // "How everyone voted": the route refuses anyone who has not finished before it reads the totals.
    const route = read("app/api/design-vote/everyone/route.ts");
    expect(route.indexOf(".complete) return json({ error: \"not_yet\" }, 403)")).toBeGreaterThan(0);
    expect(route.indexOf(".complete) return json({ error: \"not_yet\" }, 403)")).toBeLessThan(route.indexOf("everyoneResults(opened.db)"));
    // No other public route or page reads the totals or the content's names.
    const walk = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((item) => (item.isDirectory() ? walk(`${dir}/${item.name}`) : [`${dir}/${item.name}`]));
    for (const file of [...walk("app/api/design-vote"), ...walk("app/design-vote")]) {
      if (file === "app/api/design-vote/everyone/route.ts") continue;
      for (const source of importsOf(file)) expect(["@/lib/designVote/everyone", "@/lib/designVote/community", "@/lib/designVote/results", "@/lib/designVote/insights", "@/lib/designVote/csv"].includes(source), `${file} imports ${source}`).toBe(false);
      expect(read(file), file).not.toMatch(/\.style\b/);
    }
  });

  it("no style name is written into any file the browser could be sent", () => {
    const styles = [...new Set(DESIGN_VOTE_ENTRIES.map((entry) => entry.style))];
    for (const file of [...components, "components/designVote/designVote.module.css", "app/design-vote/page.tsx", "lib/designVote/types.ts"]) for (const style of styles) expect(read(file), `${file} names ${style}`).not.toContain(style);
  });
});
