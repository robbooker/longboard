import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd());
const SOURCE_DIRS = ["app", "components", "lib", "services"] as const;
const SOURCE_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const SKIP_DIRS = new Set(["node_modules", ".next", "dist", "coverage"]);

const LEGACY_ABLY_IMPORT =
  /(?:^|[^\w$])(?:from\s+["']ably(?:\/[^"']*)?["']|import\s*\(\s*["']ably(?:\/[^"']*)?["']\s*\)|require\s*\(\s*["']ably(?:\/[^"']*)?["']\s*\)|vi\.mock\s*\(\s*["']ably(?:\/[^"']*)?["'])/m;

const SERVER_PKG_IMPORT =
  /(?:^|[^\w$])(?:from\s+["']@ably\/pubsub-server(?:\/[^"']*)?["']|import\s*\(\s*["']@ably\/pubsub-server(?:\/[^"']*)?["']\s*\)|require\s*\(\s*["']@ably\/pubsub-server(?:\/[^"']*)?["']\s*\))/m;

const DEVICE_PKG_IMPORT =
  /(?:^|[^\w$])(?:from\s+["']@ably\/pubsub-device(?:\/[^"']*)?["']|import\s*\(\s*["']@ably\/pubsub-device(?:\/[^"']*)?["']\s*\)|require\s*\(\s*["']@ably\/pubsub-device(?:\/[^"']*)?["']\s*\))/m;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) walk(full, out);
    else if (SOURCE_EXTS.has(extname(entry))) out.push(full);
  }
  return out;
}

describe("Ably MAU package boundaries", () => {
  const files = SOURCE_DIRS.flatMap((dir) => walk(join(ROOT, dir)));

  it("never imports the legacy ably package under app/, components/, lib/ or services/", () => {
    const offenders: string[] = [];
    for (const file of files) {
      const rel = relative(ROOT, file);
      if (rel === "lib/__tests__/ablyMauPackages.test.ts") continue;
      const content = readFileSync(file, "utf8");
      if (LEGACY_ABLY_IMPORT.test(content)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  it("never imports @ably/pubsub-server in client modules or @ably/pubsub-device in server routes/services", () => {
    const serverInClient: string[] = [];
    const deviceInServer: string[] = [];
    for (const file of files) {
      const rel = relative(ROOT, file);
      if (rel === "lib/__tests__/ablyMauPackages.test.ts") continue;
      const content = readFileSync(file, "utf8");
      const isClient = /^\s*["']use client["'];?/m.test(content);
      if (isClient && SERVER_PKG_IMPORT.test(content)) serverInClient.push(rel);
      if ((rel.startsWith("app/api/") || rel.startsWith("services/")) && DEVICE_PKG_IMPORT.test(content)) {
        deviceInServer.push(rel);
      }
    }
    expect(serverInClient).toEqual([]);
    expect(deviceInServer).toEqual([]);
  });

  it("removes legacy ably from package manifests", () => {
    for (const rel of ["package.json", "services/market-data/package.json"]) {
      const pkg = JSON.parse(readFileSync(join(ROOT, rel), "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      expect(pkg.dependencies?.ably, `${rel} dependencies.ably`).toBeUndefined();
      expect(pkg.devDependencies?.ably, `${rel} devDependencies.ably`).toBeUndefined();
    }
  });
});
