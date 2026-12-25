#!/usr/bin/env node
// The tests for one chat area.
//
//   npm run test:area                       the areas, with how many tests each has
//   npm run test:area -- gainers            run the unit tests for Gainers, and name its browser tests
//   npm run test:area -- gainers --list     only list them
//   npm run test:area -- gainers --browser  run the unit tests, then the browser tests too (slow)
//   npm run test:area -- billing            the same for Membership and Billing (Stripe, entitlements, joining)
//
// Areas: the ones in scripts/area-walls/areas.json, plus "desk" (the Trading Desk, whose files are
// listed in scripts/desk-wall/rules.json).
//   Unit tests     every lib/**/__tests__/*.test.ts file that imports one of the area's files, plus
//                  any the area names under "tests". Nothing to keep up to date by hand.
//   Browser tests  the entries in scripts/tests/browser-manifest.mjs tagged area: '<id>'.
// This is a way to pick tests, nothing more: CI still runs every test on every pull request.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createGraph, matcher } from "../desk-wall/graph.mjs";
import { readConfig } from "./check.mjs";

const UNIT_TESTS = "lib/**/__tests__/**/*.test.ts";

/** Every area that tests can be picked for: { id, name, has(file), tests: [globs] }. */
export function testAreas(root) {
  const config = readConfig(root);
  const desk = JSON.parse(readFileSync(path.join(root, "scripts/desk-wall/rules.json"), "utf8"));
  return [
    ...config.areas.map((area) => ({ id: area.id, name: area.name, has: matcher(area.files), tests: area.tests ?? [] })),
    { id: "desk", name: "Trading Desk", has: matcher(desk.deskFiles), tests: ["lib/__tests__/deskWall.test.ts", "lib/__tests__/tradingDesk*.test.ts", "lib/__tests__/tradeZero*.test.ts"] },
  ];
}

/** The unit test files for one area, sorted. */
export function unitTestsFor(root, area, graph = createGraph(root)) {
  const named = matcher(area.tests);
  const isTest = matcher([UNIT_TESTS]);
  return graph
    .files(["lib"])
    .filter(isTest)
    .filter((file) => named(file) || graph.imports(file).some((found) => found.target && area.has(found.target)))
    .sort();
}

/** The browser tests tagged for one area: their names as run-browser-tests.mjs takes them. */
export function browserTestsFor(tests, id) {
  const tagged = tests.filter((test) => [test.area ?? []].flat().includes(id));
  return { run: [...new Set(tagged.filter((test) => !test.retired).map((test) => test.name))].sort(), retired: [...new Set(tagged.filter((test) => test.retired).map((test) => test.name))].sort() };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const args = process.argv.slice(2);
  const id = args.find((arg) => !arg.startsWith("--"));
  const areas = testAreas(root);
  const { TESTS } = await import("../tests/browser-manifest.mjs");
  const graph = createGraph(root);

  if (!id) {
    console.log("Pick an area: npm run test:area -- <area> [--list] [--browser]\n");
    for (const area of areas) {
      console.log(`  ${area.id.padEnd(9)} ${area.name}: ${unitTestsFor(root, area, graph).length} unit test files, ${browserTestsFor(TESTS, area.id).run.length} browser tests`);
    }
    process.exit(0);
  }
  const area = areas.find((a) => a.id === id);
  if (!area) {
    console.error(`No area called "${id}". The areas: ${areas.map((a) => a.id).join(", ")}.`);
    process.exit(1);
  }
  const unit = unitTestsFor(root, area, graph);
  const browser = browserTestsFor(TESTS, area.id);
  console.log(`${area.name}: ${unit.length} unit test files`);
  for (const file of unit) console.log(`  ${file}`);
  console.log(`${area.name}: ${browser.run.length} browser tests`);
  for (const name of browser.run) console.log(`  ${name}`);
  for (const name of browser.retired) console.log(`  ${name} (retired, not run)`);
  if (browser.run.length) console.log(`Run the browser tests: node scripts/tests/run-browser-tests.mjs ${browser.run.join(" ")}`);
  if (args.includes("--list")) process.exit(0);

  const run = (command, list) => spawnSync(command, list, { cwd: root, stdio: "inherit" }).status ?? 1;
  let status = 0;
  if (unit.length) status = run(path.join(root, "node_modules/.bin/vitest"), ["run", ...unit]);
  if (status === 0 && args.includes("--browser") && browser.run.length) status = run(process.execPath, ["scripts/tests/run-browser-tests.mjs", ...browser.run]);
  process.exit(status);
}
