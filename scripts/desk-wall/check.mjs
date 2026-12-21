#!/usr/bin/env node
// The Trading Desk wall. Run by the "Chat release checks" job on every pull request:
//
//   node scripts/desk-wall/check.mjs
//
// The Trading Desk places real orders, so a change somewhere else in the app must not be able to
// break it by accident. This check reads every import in app/, components/ and lib/ and fails
// the pull request when one crosses the wall in a way scripts/desk-wall/rules.json does not list:
//
//   Rule 1 (into the desk)   Only the listed outside files may import desk files, and only the
//                            front-door files named for them.
//   Rule 2 (out of the desk) Desk files may import only the listed outside files.
//   Rule 3 (desk routes)     No desk API route may load Ably, LiveKit, Stripe, an AI client, web
//                            push or node:child_process, however many files away. Followed through
//                            run-time imports only; type-only imports cannot load anything.
//
// An import the check cannot follow (import(someVariable), or a path that points at no file) in a
// desk file, or on the way from a desk route, also fails: the wall cannot vouch for it.
//
// No dependencies beyond the TypeScript compiler already in node_modules. Tests:
// lib/__tests__/deskWall.test.ts.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createGraph, matcher } from "./graph.mjs";

const RULES_FILE = "scripts/desk-wall/rules.json";

const isFile = (id) => !id.startsWith("pkg:") && !id.startsWith("node:");
const show = (id) => id.replace(/^pkg:/, "");

/** "@ably/*" matches the package @ably/anything; "node:child_process" matches the built-in. */
function bannedMatcher(patterns) {
  const match = matcher((patterns ?? []).map((p) => (p.startsWith("node:") ? p : `pkg:${p}`)));
  return (id) => match(id) || (id.startsWith("node:") && match(id.split("/")[0]));
}

function entryProblems(rules) {
  const problems = [];
  const need = (entry, where, fields) => {
    for (const field of fields) {
      const value = entry?.[field];
      const empty = Array.isArray(value) ? value.length === 0 : typeof value !== "string" || !value.trim();
      if (empty) problems.push(`${where}: "${field}" is missing. Every entry needs ${fields.map((f) => `"${f}"`).join(", ")}.`);
    }
  };
  (rules.into ?? []).forEach((e, i) => need(e, `into[${i}]${e?.from ? ` (${e.from})` : ""}`, ["from", "mayImport", "reason", "owner"]));
  (rules.outOf ?? []).forEach((e, i) => need(e, `outOf[${i}]${e?.file ? ` (${e.file})` : ""}`, ["file", "reason", "owner"]));
  (rules.exceptions ?? []).forEach((e, i) => need(e, `exceptions[${i}]${e?.name ? ` (${e.name})` : ""}`, ["name", "through", "reaches", "reason", "owner", "added"]));
  return problems;
}

/**
 * Check the repo at `root` against `rules` (the parsed rules.json).
 * Returns { ok, problems: [{ rule, title, lines, fix }], stats }.
 */
export function checkDeskWall({ root, rules }) {
  const started = Date.now();
  const graph = createGraph(root);
  const problems = [];
  const add = (rule, title, lines, fix) => problems.push({ rule, title, lines, fix });

  for (const line of entryProblems(rules)) {
    add("rules", "An entry in the rules file is incomplete.", [line], `Fill it in, in ${RULES_FILE}.`);
  }

  const isDesk = matcher(rules.deskFiles);
  const isRoute = matcher(rules.deskRoutes);
  const files = graph.files(rules.scan, rules.ignore);
  const deskFiles = files.filter(isDesk);
  const frontDoors = [...new Set((rules.into ?? []).flatMap((e) => e.mayImport ?? []))].sort();
  const intoAllowed = new Map((rules.into ?? []).map((e) => [e.from, new Set(e.mayImport ?? [])]));
  const outAllowed = new Set((rules.outOf ?? []).map((e) => e.file));
  const intoSeen = new Set();
  const outSeen = new Set();
  let crossingsIn = 0;
  let crossingsOut = 0;

  for (const file of files) {
    const fromDesk = isDesk(file);
    for (const found of graph.imports(file)) {
      const at = `${file}:${found.line}`;
      if (found.problem) {
        // Outside the desk these are picked up by rule 3 only when a desk route can reach them.
        if (!fromDesk) continue;
        const what = found.problem === "computed" ? "builds its import path while running" : `imports "${found.spec}", which points at no file`;
        add(
          "unfollowable",
          "A desk file has an import the check cannot follow.",
          [`${at} ${what} (${found.how}).`],
          "Write the import as a plain quoted path to a real file, so the wall can see where it goes.",
        );
        continue;
      }
      if (!isFile(found.target)) continue;
      const toDesk = isDesk(found.target);
      const kind = found.typeOnly ? `${found.how}, type only` : found.how;
      if (!fromDesk && toDesk) {
        crossingsIn++;
        intoSeen.add(`${file} > ${found.target}`);
        if (intoAllowed.get(file)?.has(found.target)) continue;
        const allowedHere = [...(intoAllowed.get(file) ?? [])];
        add(
          1,
          "A file outside the Trading Desk reaches into it.",
          [
            `${at} imports ${found.target} (${kind}).`,
            allowedHere.length
              ? `${file} may only import: ${allowedHere.join(", ")}.`
              : `${file} is not on the list of files allowed to import the desk.`,
          ],
          `Use what the desk already offers through its front-door files (${frontDoors.join(", ") || "none listed"}), or move the shared piece to a file outside the desk. ` +
            `If the rest of the app really needs this, add { "from": "${file}", "mayImport": ["${found.target}"], "reason": ..., "owner": ... } under "into" in ${RULES_FILE}.`,
        );
      } else if (fromDesk && !toDesk) {
        crossingsOut++;
        outSeen.add(found.target);
        if (outAllowed.has(found.target)) continue;
        add(
          2,
          "A Trading Desk file leans on a file outside the desk that is not on its list.",
          [`${at} imports ${found.target} (${kind}).`, "A later change to that file could then break the desk."],
          `Keep what the desk needs inside the desk, or use a file already on its list. ` +
            `If the desk really needs it, add { "file": "${found.target}", "reason": ..., "owner": ... } under "outOf" in ${RULES_FILE}.`,
        );
      }
    }
  }

  // Allow-list lines that nothing uses any more: permission left lying around. Take them out.
  for (const entry of rules.into ?? []) {
    for (const target of entry.mayImport ?? []) {
      if (intoSeen.has(`${entry.from} > ${target}`)) continue;
      add("stale", "An allowed crossing is no longer used.", [`${entry.from} no longer imports ${target}.`], `Good news: remove it from "into" in ${RULES_FILE} so it cannot quietly come back.`);
    }
  }
  for (const entry of rules.outOf ?? []) {
    if (outSeen.has(entry.file)) continue;
    add("stale", "An allowed crossing is no longer used.", [`No desk file imports ${entry.file} any more.`], `Good news: remove it from "outOf" in ${RULES_FILE} so it cannot quietly come back.`);
  }

  // Rule 3: what each desk route ends up loading at run time.
  const isBanned = bannedMatcher(rules.bannedFromDeskRoutes);
  const exceptions = rules.exceptions ?? [];
  const exceptionUsed = new Set();
  const routes = files.filter(isRoute);
  const unfollowable = new Map();
  for (const route of routes) {
    const reached = graph.reach(route, { runtimeOnly: true });
    for (const id of reached.keys()) {
      if (isFile(id)) {
        for (const found of graph.imports(id)) {
          if (found.problem && !found.typeOnly && !isDesk(id) && !unfollowable.has(`${id}:${found.line}`)) {
            unfollowable.set(`${id}:${found.line}`, { found, chain: graph.chain(reached, id) });
          }
        }
        continue;
      }
      if (!isBanned(id)) continue;
      // An exception excuses the ways that pass through its named file. Look for any other way.
      const excused = exceptions.filter((e) => bannedMatcher([e.reaches])(id) && reached.has(e.through));
      let chain = graph.chain(reached, id);
      if (excused.length) {
        const through = new Set(excused.map((e) => e.through));
        // reach() notes a skipped file but does not follow its imports, so anything still
        // reached got there some other way.
        const around = graph.reach(route, { runtimeOnly: true, skip: (file) => through.has(file) });
        excused.forEach((e) => exceptionUsed.add(e));
        if (!around.has(id)) continue;
        chain = graph.chain(around, id);
      }
      add(
        3,
        `A Trading Desk route would load ${show(id)}.`,
        ["The chain, file by file:", ...chain.map((step, i) => `  ${i === 0 ? "  " : "> "}${show(step)}`)],
        `Desk routes place and cancel real orders and must not depend on ${show(id)}. Cut the chain at the first step that is not the desk's business: ` +
          `usually by moving the small thing the desk needs into its own file, away from the code that imports ${show(id)}. ` +
          `If it cannot be cut in this pull request, record a named, dated exception under "exceptions" in ${RULES_FILE} (name, through, reaches, reason, owner, added).`,
      );
    }
  }
  for (const [at, { found, chain }] of unfollowable) {
    add(
      "unfollowable",
      "A file that a Trading Desk route loads has an import the check cannot follow.",
      [
        `${at} ${found.problem === "computed" ? "builds its import path while running" : `imports "${found.spec}", which points at no file`} (${found.how}).`,
        "How the route gets there:",
        ...chain.map((step, i) => `  ${i === 0 ? "  " : "> "}${step}`),
      ],
      "Write the import as a plain quoted path to a real file, or keep that file out of what the desk's routes load.",
    );
  }
  for (const entry of exceptions) {
    if (exceptionUsed.has(entry)) continue;
    add("stale", "An exception is no longer needed.", [`"${entry.name}": no desk route reaches ${entry.reaches} through ${entry.through} any more.`], `Good news: remove it from "exceptions" in ${RULES_FILE}.`);
  }

  return {
    ok: problems.length === 0,
    problems,
    stats: {
      files: files.length,
      deskFiles: deskFiles.length,
      routes: routes.length,
      crossingsIn,
      crossingsOut,
      filesReachingIn: new Set([...intoSeen].map((pair) => pair.split(" > ")[0])).size,
      outsideFilesUsed: outSeen.size,
      exceptionsInUse: exceptionUsed.size,
      ms: Date.now() - started,
    },
  };
}

export function formatReport(result) {
  const { stats, problems } = result;
  const out = [];
  if (result.ok) {
    out.push(
      `Trading Desk wall: OK. ${stats.deskFiles} desk files, ${stats.filesReachingIn} outside files reach in (${stats.crossingsIn} imports), ` +
        `the desk uses ${stats.outsideFilesUsed} outside files (${stats.crossingsOut} imports), ${stats.routes} desk routes load nothing banned` +
        `${stats.exceptionsInUse ? ` apart from ${stats.exceptionsInUse} recorded exception(s)` : ""}. Checked ${stats.files} files in ${stats.ms} ms.`,
    );
    return out.join("\n");
  }
  out.push(`Trading Desk wall: ${problems.length} problem${problems.length === 1 ? "" : "s"}.`);
  out.push("");
  out.push("The Trading Desk places real orders. This check keeps the rest of the app from reaching into it,");
  out.push("and keeps it from leaning on the rest of the app, so a change elsewhere cannot break it by accident.");
  problems.forEach((problem, i) => {
    out.push("");
    out.push(`${i + 1}. ${problem.title}${typeof problem.rule === "number" ? ` (rule ${problem.rule})` : ""}`);
    for (const line of problem.lines) out.push(`   ${line}`);
    out.push(`   How to fix: ${problem.fix}`);
  });
  out.push("");
  out.push(`The rules, with a reason and an owner for every allowed crossing: ${RULES_FILE}`);
  out.push("Run it yourself: node scripts/desk-wall/check.mjs");
  return out.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(process.argv[2] ?? process.cwd());
  let rules;
  try {
    rules = JSON.parse(readFileSync(path.join(root, RULES_FILE), "utf8"));
  } catch (error) {
    console.error(`Trading Desk wall: could not read ${RULES_FILE} (${error.message}). It must be valid JSON.`);
    process.exit(1);
  }
  const result = checkDeskWall({ root, rules });
  (result.ok ? console.log : console.error)(formatReport(result));
  process.exit(result.ok ? 0 : 1);
}
