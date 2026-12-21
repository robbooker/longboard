import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { checkDeskWall, formatReport } from "../../scripts/desk-wall/check.mjs";
import { readImports } from "../../scripts/desk-wall/graph.mjs";

// The Trading Desk wall (scripts/desk-wall/check.mjs), tried on small made-up repos: a folder per
// case, written to a temp folder, each with a few files and its own rules. The last tests run the
// real rules against this repo.

type Files = Record<string, string>;
type Problem = { rule: number | string; title: string; lines: string[]; fix: string };

const made: string[] = [];
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const TSCONFIG = JSON.stringify({ compilerOptions: { moduleResolution: "bundler", module: "esnext", jsx: "preserve", paths: { "@/*": ["./*"] } } });

/** The clean fixture: one allowed way in, one allowed way out, one desk route. */
const CLEAN: Files = {
  "tsconfig.json": TSCONFIG,
  "lib/apps.ts": `import { canOpenDesk } from "@/lib/tradingDeskAccess";\nexport const apps = [canOpenDesk];\n`,
  "lib/tradingDeskAccess.ts": `import { isOwner } from "@/lib/auth";\nexport const canOpenDesk = () => isOwner();\n`,
  "lib/tradeZeroOrders.ts": `export const placeOrder = () => "sent";\n`,
  "lib/auth.ts": `export const isOwner = () => true;\n`,
  "lib/stockClub.ts": `export const picks = [];\n`,
  "app/api/trading-desk/order/route.ts": `import { isOwner } from "@/lib/auth";\nimport { placeOrder } from "../../../../lib/tradeZeroOrders";\nexport const POST = () => isOwner() && placeOrder();\n`,
};

const RULES = {
  scan: ["app", "components", "lib"],
  ignore: ["**/__tests__/**"],
  deskFiles: ["lib/tradingDesk*.ts", "lib/tradeZero*.ts", "components/chat/tradingDesk/**", "app/api/trading-desk/**"],
  deskRoutes: ["app/api/trading-desk/**"],
  into: [{ from: "lib/apps.ts", mayImport: ["lib/tradingDeskAccess.ts"], reason: "The Apps list.", owner: "Rob" }],
  outOf: [{ file: "lib/auth.ts", reason: "Sign-in.", owner: "Rob" }],
  bannedFromDeskRoutes: ["@ably/*", "livekit-server-sdk", "stripe", "@anthropic-ai/sdk", "web-push", "openai", "node:child_process"],
  exceptions: [] as Array<Record<string, string>>,
};

function fixture(changes: Files = {}): string {
  const root = mkdtempSync(join(tmpdir(), "desk-wall-"));
  made.push(root);
  for (const [file, text] of Object.entries({ ...CLEAN, ...changes })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

function run(changes: Files = {}, rules: Partial<typeof RULES> = {}) {
  const result = checkDeskWall({ root: fixture(changes), rules: { ...RULES, ...rules } });
  return { ...result, problems: result.problems as Problem[], text: formatReport(result) };
}

describe("Trading Desk wall: clean case", () => {
  it("passes when every crossing is on the lists", () => {
    const result = run();
    expect(result.problems).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.stats).toMatchObject({ deskFiles: 3, routes: 1, crossingsIn: 1, crossingsOut: 2, filesReachingIn: 1, outsideFilesUsed: 1 });
    expect(result.text).toMatch(/^Trading Desk wall: OK\./);
  });

  it("leaves test files out", () => {
    const result = run({ "lib/__tests__/orders.test.ts": `import { placeOrder } from "@/lib/tradeZeroOrders";\nplaceOrder();\n` });
    expect(result.ok).toBe(true);
  });
});

describe("rule 1: only listed outside files may import the desk, and only their front door", () => {
  it("fails when an unlisted outside file imports a desk file", () => {
    const result = run({ "lib/toasts.ts": `import { placeOrder } from "@/lib/tradeZeroOrders";\nexport const t = placeOrder;\n` });
    expect(result.ok).toBe(false);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0].rule).toBe(1);
    expect(result.text).toContain("lib/toasts.ts:1 imports lib/tradeZeroOrders.ts (import).");
    expect(result.text).toContain("lib/toasts.ts is not on the list of files allowed to import the desk.");
    expect(result.text).toContain("How to fix:");
    expect(result.text).toContain("scripts/desk-wall/rules.json");
  });

  it("fails when a listed file imports a desk file other than its front door", () => {
    const result = run({ "lib/apps.ts": `import { canOpenDesk } from "@/lib/tradingDeskAccess";\nimport { placeOrder } from "./tradeZeroOrders";\nexport const apps = [canOpenDesk, placeOrder];\n` });
    expect(result.problems.map((p) => p.rule)).toEqual([1]);
    expect(result.text).toContain("lib/apps.ts:2 imports lib/tradeZeroOrders.ts");
    expect(result.text).toContain("lib/apps.ts may only import: lib/tradingDeskAccess.ts.");
  });

  it("sees a re-export, a type-only import and a literal dynamic import as crossings too", () => {
    const result = run({
      "lib/barrel.ts": `export { placeOrder } from "@/lib/tradeZeroOrders";\n`,
      "lib/types.ts": `import type { placeOrder } from "@/lib/tradeZeroOrders";\nexport type Place = typeof placeOrder;\n`,
      "components/Shell.tsx": `export const load = () => import("@/lib/tradeZeroOrders");\n`,
    });
    expect(result.problems.map((p) => p.rule)).toEqual([1, 1, 1]);
    expect(result.text).toContain("lib/barrel.ts:1 imports lib/tradeZeroOrders.ts (re-export).");
    expect(result.text).toContain("lib/types.ts:1 imports lib/tradeZeroOrders.ts (import, type only).");
    expect(result.text).toContain("components/Shell.tsx:1 imports lib/tradeZeroOrders.ts (dynamic import).");
  });

  it("fails on a listed crossing that is no longer used, so the list cannot only grow", () => {
    const result = run({ "lib/apps.ts": `export const apps = [];\n` });
    expect(result.problems.map((p) => p.rule)).toEqual(["stale"]);
    expect(result.text).toContain("lib/apps.ts no longer imports lib/tradingDeskAccess.ts.");
  });
});

describe("rule 2: desk files may import only listed outside files", () => {
  it("fails when a desk file imports an unlisted outside file", () => {
    const result = run({ "lib/tradeZeroOrders.ts": `import { picks } from "@/lib/stockClub";\nexport const placeOrder = () => picks;\n` });
    expect(result.problems.map((p) => p.rule)).toEqual([2]);
    expect(result.text).toContain("lib/tradeZeroOrders.ts:1 imports lib/stockClub.ts (import).");
    expect(result.text).toContain('"outOf"');
  });

  it("lets desk files import each other and npm packages freely", () => {
    const result = run({ "lib/tradeZeroOrders.ts": `import { z } from "zod";\nimport { canOpenDesk } from "./tradingDeskAccess";\nexport const placeOrder = () => [z, canOpenDesk];\n` });
    expect(result.ok).toBe(true);
  });
});

describe("rule 3: no desk route may load a banned package at run time", () => {
  it("fails and prints the chain file by file", () => {
    const result = run({
      "lib/auth.ts": `import { agentAllowed } from "./agents";\nexport const isOwner = () => agentAllowed();\n`,
      "lib/agents.ts": `import Anthropic from "@anthropic-ai/sdk";\nexport const agentAllowed = () => !!Anthropic;\n`,
    });
    expect(result.problems.map((p) => p.rule)).toEqual([3]);
    expect(result.problems[0].title).toBe("A Trading Desk route would load @anthropic-ai/sdk.");
    expect(result.problems[0].lines.map((line) => line.trim())).toEqual([
      "The chain, file by file:",
      "app/api/trading-desk/order/route.ts",
      "> lib/auth.ts",
      "> lib/agents.ts",
      "> @anthropic-ai/sdk",
    ]);
  });

  it("catches each banned name, sub-paths and a built-in written without node:", () => {
    for (const [spec, shown] of [
      ["@ably/pubsub-server", "@ably/pubsub-server"],
      ["livekit-server-sdk", "livekit-server-sdk"],
      ["stripe/lib/thing", "stripe"],
      ["web-push", "web-push"],
      ["openai/resources", "openai"],
      ["child_process", "node:child_process"],
      ["node:child_process", "node:child_process"],
    ]) {
      const result = run({ "lib/auth.ts": `import * as x from "${spec}";\nexport const isOwner = () => !!x;\n` });
      expect(result.problems.map((p) => p.title), spec).toEqual([`A Trading Desk route would load ${shown}.`]);
    }
  });

  it("ignores a type-only import: it loads nothing at run time", () => {
    const result = run({
      "lib/auth.ts": `import type { Agent } from "./agents";\nimport { type Other } from "./agents";\nexport type { Agent } from "./agents";\nexport const isOwner = (a?: Agent | Other) => !a;\n`,
      "lib/agents.ts": `import Anthropic from "@anthropic-ai/sdk";\nexport type Agent = { id: string };\nexport type Other = Agent;\nexport const client = Anthropic;\n`,
    });
    expect(result.problems).toEqual([]);
  });

  it("follows a literal dynamic import and a re-export", () => {
    const viaDynamic = run({
      "lib/auth.ts": `export const isOwner = async () => (await import("./push")).send();\n`,
      "lib/push.ts": `import webpush from "web-push";\nexport const send = () => webpush;\n`,
    });
    expect(viaDynamic.problems.map((p) => p.rule)).toEqual([3]);
    expect(viaDynamic.text).toContain("> lib/push.ts");

    const viaReExport = run({
      "lib/auth.ts": `export * from "./billing";\nexport const isOwner = () => true;\n`,
      "lib/billing.ts": `import Stripe from "stripe";\nexport const stripe = Stripe;\n`,
    });
    expect(viaReExport.problems.map((p) => p.title)).toEqual(["A Trading Desk route would load stripe."]);
  });

  it("does not mind a banned package that no desk route reaches", () => {
    const result = run({ "lib/stockClub.ts": `import Stripe from "stripe";\nexport const picks = [Stripe];\n` });
    expect(result.ok).toBe(true);
  });
});

describe("imports the check cannot follow", () => {
  it("fails on a computed import in a desk file", () => {
    const result = run({ "lib/tradeZeroOrders.ts": `export const placeOrder = (name: string) => import(name);\n` });
    expect(result.problems.map((p) => p.rule)).toEqual(["unfollowable"]);
    expect(result.text).toContain("lib/tradeZeroOrders.ts:1 builds its import path while running (dynamic import).");
  });

  it("fails on a computed import in a file a desk route loads, and shows how the route gets there", () => {
    const result = run({ "lib/auth.ts": `export const isOwner = (name: string) => import(\`./\${name}\`);\n` });
    expect(result.problems.map((p) => p.rule)).toEqual(["unfollowable"]);
    expect(result.text).toContain("> lib/auth.ts");
  });

  it("fails on a desk import that points at no file", () => {
    const result = run({ "lib/tradeZeroOrders.ts": `import { gone } from "./tradeZeroGone";\nexport const placeOrder = () => gone;\n` });
    expect(result.problems.map((p) => p.rule)).toEqual(["unfollowable"]);
    expect(result.text).toContain('imports "./tradeZeroGone", which points at no file');
  });

  it("leaves a computed import alone where no desk route can reach it", () => {
    const result = run({ "lib/stockClub.ts": `export const picks = (name: string) => import(name);\n` });
    expect(result.ok).toBe(true);
  });
});

describe("exceptions and the rules file", () => {
  const leak: Files = {
    "lib/auth.ts": `import { agentAllowed } from "./agents";\nexport const isOwner = () => agentAllowed();\n`,
    "lib/agents.ts": `import Anthropic from "@anthropic-ai/sdk";\nexport const agentAllowed = () => !!Anthropic;\n`,
  };
  const exception = { name: "sign-in loads the agents file", through: "lib/agents.ts", reaches: "@anthropic-ai/sdk", reason: "Auth refactor is its own PR.", owner: "Rob", added: "2026-12-21" };

  it("a named, dated exception lets a known chain through, and says so", () => {
    const result = run(leak, { exceptions: [exception] });
    expect(result.problems).toEqual([]);
    expect(result.stats.exceptionsInUse).toBe(1);
    expect(result.text).toContain("apart from 1 recorded exception(s)");
  });

  it("an exception covers only the chain through its file: another way to the same package still fails", () => {
    const result = run(
      { ...leak, "lib/tradeZeroOrders.ts": `import Anthropic from "@anthropic-ai/sdk";\nexport const placeOrder = () => Anthropic;\n` },
      { exceptions: [exception] },
    );
    expect(result.problems.map((p) => p.rule)).toEqual([3]);
    expect(result.text).toContain("> lib/tradeZeroOrders.ts");
  });

  it("an exception that is no longer needed fails until it is removed", () => {
    const result = run({}, { exceptions: [exception] });
    expect(result.problems.map((p) => p.rule)).toEqual(["stale"]);
    expect(result.text).toContain("sign-in loads the agents file");
  });

  it("every entry needs a reason and an owner", () => {
    const result = run({}, { outOf: [{ file: "lib/auth.ts", reason: "", owner: "Rob" }], into: [{ from: "lib/apps.ts", mayImport: ["lib/tradingDeskAccess.ts"], reason: "The Apps list." } as never] });
    expect(result.problems.map((p) => p.rule)).toEqual(["rules", "rules"]);
    expect(result.text).toContain('"owner" is missing');
    expect(result.text).toContain('"reason" is missing');
  });
});

describe("reading imports", () => {
  it("tells run-time imports from type-only ones", () => {
    const found = readImports(
      "x.ts",
      [
        `import a from "a";`,
        `import type b from "b";`,
        `import { type c1, type c2 } from "c";`,
        `import { type d1, d2 } from "d";`,
        `import "e";`,
        `export * from "f";`,
        `export type { g } from "g";`,
        `const h = require("h");`,
        `type I = import("i").I;`,
        `const j = () => import("j");`,
        `const k = (n: string) => import(n);`,
      ].join("\n"),
    );
    expect(found.map((f: { spec: string | null; typeOnly: boolean }) => `${f.spec}:${f.typeOnly ? "type" : "run"}`)).toEqual([
      "a:run", "b:type", "c:type", "d:run", "e:run", "f:run", "g:type", "h:run", "i:type", "j:run", "null:run",
    ]);
  });
});

// Reading the whole repo took 3.5 s on a CI runner, close to the 5 s default limit per test.
describe("the real repo", { timeout: 30_000 }, () => {
  const root = process.cwd();
  const rules = JSON.parse(readFileSync(resolve(root, "scripts/desk-wall/rules.json"), "utf8"));

  it("passes its own wall, quickly", () => {
    const result = checkDeskWall({ root, rules });
    expect(formatReport(result)).toMatch(/^Trading Desk wall: OK\./);
    expect(result.stats.ms).toBeLessThan(10_000);
  });

  it("guards the desk's routes and gives every crossing a reason and an owner", () => {
    const result = checkDeskWall({ root, rules });
    expect(result.stats.routes).toBeGreaterThanOrEqual(17);
    for (const entry of [...rules.into, ...rules.outOf, ...rules.exceptions]) {
      expect(entry.reason, JSON.stringify(entry)).toBeTruthy();
      expect(entry.owner, JSON.stringify(entry)).toBeTruthy();
    }
    for (const name of ["@ably/*", "livekit-server-sdk", "stripe", "@anthropic-ai/sdk", "web-push", "openai", "node:child_process"]) {
      expect(rules.bannedFromDeskRoutes).toContain(name);
    }
  });

  it("the script exits 1 with a plain explanation on a broken wall, and 0 on a clean one", () => {
    const script = resolve(root, "scripts/desk-wall/check.mjs");
    const withRules = (changes: Files) => fixture({ "scripts/desk-wall/rules.json": JSON.stringify(RULES), ...changes });
    const clean = spawnSync(process.execPath, [script, withRules({})], { encoding: "utf8" });
    expect(clean.status, clean.stderr).toBe(0);
    expect(clean.stdout).toMatch(/^Trading Desk wall: OK\./);
    const broken = spawnSync(process.execPath, [script, withRules({ "lib/toasts.ts": `import { placeOrder } from "@/lib/tradeZeroOrders";\nexport const t = placeOrder;\n` })], { encoding: "utf8" });
    expect(broken.status).toBe(1);
    expect(broken.stderr).toContain("Trading Desk wall: 1 problem.");
    expect(broken.stderr).toContain("The Trading Desk places real orders.");
    expect(broken.stderr).toContain("How to fix:");
  });
});
