import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DESIGN_VOTE_ENTRIES } from "@/content/designVote";

// The vote is blind. The style names live in content/designVote.ts, and anything a browser script
// imports ends up in the page. So no file that runs in the browser, and no public page, may import
// that content file; the only way a design reaches the voting page is through publicState
// (lib/designVote/ballot.ts), which hands out an id and a picture.
const root = process.cwd();
const read = (file: string) => readFileSync(resolve(root, file), "utf8");
const importsOf = (file: string) => [...read(file).matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]);
/** Imports that bring code or data with them (an `import type` line brings nothing into a bundle). */
const valueImportsOf = (file: string) => [...read(file).matchAll(/^import (?!type )[^;]*?from\s+"([^"]+)"/gm)].map((match) => match[1]);
const CONTENT = /content\/designVote(\.ts)?$/;
// Server files that may read the styles: the flags reader, and through it the routes and admin pages.
const SERVER_ONLY = ["@/lib/designVote/flags", "@/lib/designVote/server", "@/lib/designVote/store", "@/lib/designVote/ballot", "@/lib/designVote/results", "@/lib/designVote/bracket", "@/lib/designVote/voter", "@/lib/designVote/draw"];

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
        expect(SERVER_ONLY.includes(source), `${file} imports ${source}`).toBe(false);
      }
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
    expect(readers.sort()).toEqual(["app/api/chat/design-vote/draw/route.ts", "app/chat/design-vote/results/page.tsx", "app/design-vote/page.tsx", "app/design-vote/rules/page.tsx", "lib/designVote/server.ts"]);
  });

  it("no style name is written into any file the browser could be sent", () => {
    const styles = [...new Set(DESIGN_VOTE_ENTRIES.map((entry) => entry.style))];
    for (const file of [...components, "components/designVote/designVote.module.css", "app/design-vote/page.tsx", "lib/designVote/types.ts"]) for (const style of styles) expect(read(file), `${file} names ${style}`).not.toContain(style);
  });
});
