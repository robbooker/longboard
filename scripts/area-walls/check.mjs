#!/usr/bin/env node
// The chat area walls. Run by the "Chat release checks" job on every pull request:
//
//   node scripts/area-walls/check.mjs            check the walls
//   node scripts/area-walls/check.mjs --map      print each area: its files, public files, crossings
//
// The chat is made of areas (Gainers, Booker Stock Club, DMs, TV, Membership and Billing, Webinar
// Sign-up, Calendar of Events, Reader, Tasks, Search, What's New, Studio and Stage, Phone
// Notifications, Games, Short Selling News, AI Insights, Runner Risk Watch, Helper, Feature Requests,
// Desk Strip, Polls, News, Clarity, Radio, Bell and Pop-up Alerts; the Trading Desk has its own, stricter wall in scripts/desk-wall). Each area is the set of files its globs in
// scripts/area-walls/areas.json match, so a new file in an area's folder, or with its name prefix,
// is guarded from the day it is added. The rule:
//
//   A file outside an area may import only that area's public files. Every other import into the
//   area fails the pull request, unless it is on the area's "allowed" list with a reason.
//
// Files inside one area import each other freely, and every area may use shared code (anything
// that belongs to no area). The lists cannot rot: an allowed crossing that is no longer used, a
// public file nobody outside uses, a named importer (onlyFrom) that has stopped importing, or a
// listed file that is gone, also fails. An import the check
// cannot follow (import(someVariable), or a path that points at no file) inside an area fails
// too: the wall cannot vouch for it.
//
// Shares the import reader with the Trading Desk wall (scripts/desk-wall/graph.mjs). Tests:
// lib/__tests__/areaWalls.test.ts. The plain-English guide: docs/chat-area-walls.md.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createGraph, matcher } from "../desk-wall/graph.mjs";

export const CONFIG_FILE = "scripts/area-walls/areas.json";
const GUIDE = "docs/chat-area-walls.md";

const isFile = (id) => !id.startsWith("pkg:") && !id.startsWith("node:");
const blank = (value) => (Array.isArray(value) ? value.length === 0 : typeof value !== "string" || !value.trim());

function configProblems(config) {
  const problems = [];
  const need = (entry, where, fields) => {
    for (const field of fields) {
      if (blank(entry?.[field])) problems.push(`${where}: "${field}" is missing. Every entry needs ${fields.map((f) => `"${f}"`).join(", ")}.`);
    }
  };
  const seen = new Set();
  (config.areas ?? []).forEach((area, i) => {
    const where = `areas[${i}]${area?.id ? ` (${area.id})` : ""}`;
    need(area, where, ["id", "name", "files"]);
    if (area?.id && seen.has(area.id)) problems.push(`${where}: two areas share the id "${area.id}".`);
    seen.add(area?.id);
    (area.public ?? []).forEach((e, j) => need(e, `${where} public[${j}]${e?.file ? ` (${e.file})` : ""}`, ["file", "offers"]));
    (area.allowed ?? []).forEach((e, j) => need(e, `${where} allowed[${j}]${e?.from ? ` (${e.from})` : ""}`, ["from", "mayImport", "reason"]));
  });
  return problems;
}

/** The areas of a config, each with a matcher for its files. */
export function readAreas(config) {
  return (config.areas ?? []).map((area) => ({ ...area, has: matcher(area.files) }));
}

/**
 * Check the repo at `root` against `config` (the parsed areas.json).
 * Returns { ok, problems: [{ rule, area, title, lines, fix }], stats, areas: [the map of each area] }.
 */
export function checkAreaWalls({ root, config }) {
  const started = Date.now();
  const graph = createGraph(root);
  const problems = [];
  const add = (rule, area, title, lines, fix) => problems.push({ rule, area, title, lines, fix });

  for (const line of configProblems(config)) {
    add("config", null, "An entry in the area file is incomplete.", [line], `Fill it in, in ${CONFIG_FILE}.`);
  }

  const areas = readAreas(config).map((area) => ({
    ...area,
    list: [],
    publicFor: new Map((area.public ?? []).map((e) => [e.file, e.onlyFrom?.length ? matcher(e.onlyFrom) : null])),
    allowedFor: new Map(),
    publicSeen: new Map(),
    allowedSeen: new Map(),
  }));
  for (const area of areas) {
    for (const entry of area.allowed ?? []) {
      const set = area.allowedFor.get(entry.from) ?? new Set();
      for (const target of entry.mayImport ?? []) set.add(target);
      area.allowedFor.set(entry.from, set);
    }
  }
  const areaOf = (file) => areas.find((area) => area.has(file)) ?? null;
  const files = graph.files(config.scan, config.ignore);

  for (const file of files) {
    const mine = areas.filter((area) => area.has(file));
    if (mine.length > 1) {
      add("config", mine[0].id, "A file belongs to two areas.", [`${file} matches the file lists of ${mine.map((a) => a.name).join(" and ")}.`], `Narrow one of the "files" lists in ${CONFIG_FILE} so each file has one home.`);
    }
    if (mine.length) mine[0].list.push(file);
  }

  const noteSeen = (map, key, value) => map.set(key, (map.get(key) ?? new Set()).add(value));
  for (const file of files) {
    const from = areaOf(file);
    for (const found of graph.imports(file)) {
      const at = `${file}:${found.line}`;
      if (found.problem) {
        if (!from) continue;
        const what = found.problem === "computed" ? "builds its import path while running" : `imports "${found.spec}", which points at no file`;
        add(
          "unfollowable",
          from.id,
          `A ${from.name} file has an import the check cannot follow.`,
          [`${at} ${what} (${found.how}).`],
          "Write the import as a plain quoted path to a real file, so the wall can see where it goes.",
        );
        continue;
      }
      if (!isFile(found.target)) continue;
      const to = areaOf(found.target);
      if (!to || to === from) continue;
      const kind = found.typeOnly ? `${found.how}, type only` : found.how;
      const only = to.publicFor.get(found.target);
      if (to.publicFor.has(found.target) && (!only || only(file))) {
        noteSeen(to.publicSeen, found.target, file);
        continue;
      }
      if (to.allowedFor.get(file)?.has(found.target)) {
        noteSeen(to.allowedSeen, `${file} > ${found.target}`, file);
        continue;
      }
      const publicFiles = [...to.publicFor.keys()].filter((p) => !to.publicFor.get(p) || to.publicFor.get(p)(file));
      const narrow = to.publicFor.has(found.target) ? (to.public.find((e) => e.file === found.target)?.onlyFrom ?? []) : null;
      add(
        "crossing",
        to.id,
        from ? `A ${from.name} file reaches into ${to.name}.` : `A file outside ${to.name} reaches into it.`,
        [
          `${at} imports ${found.target} (${kind}).`,
          narrow
            ? `${found.target} is a public file of ${to.name}, but only for: ${narrow.join(", ")}.`
            : `${found.target} is inside the ${to.name} area and is not one of its public files.`,
          `A later change inside ${to.name} could then break ${from ? from.name : file} without anyone noticing.`,
        ],
        `Use what ${to.name} already offers through its public files (${publicFiles.join(", ") || "none listed"}), or move the shared piece into a file that belongs to no area. ` +
          `If this crossing really is needed, add { "from": "${file}", "mayImport": ["${found.target}"], "reason": ... } under "allowed" for "${to.id}" in ${CONFIG_FILE}, and list it under "To untangle later" in ${GUIDE}.`,
      );
    }
  }

  // Lists that nothing uses any more: permission left lying around. Take them out.
  for (const area of areas) {
    for (const entry of area.public ?? []) {
      if (!entry.file) continue;
      if (!existsSync(path.join(root, entry.file)) || !area.has(entry.file)) {
        add("stale", area.id, "A public file is not in its area.", [`${entry.file} is listed as a public file of ${area.name}, but ${existsSync(path.join(root, entry.file)) ? `it is not one of ${area.name}'s files` : "no such file exists"}.`], `Remove it from "public" for "${area.id}" in ${CONFIG_FILE}, or correct the path.`);
      } else if (!area.publicSeen.has(entry.file)) {
        add("stale", area.id, "A public file is no longer used from outside.", [`Nothing outside ${area.name} imports ${entry.file} any more${entry.onlyFrom?.length ? ` (it is public only for ${entry.onlyFrom.join(", ")})` : ""}.`], `Good news: remove it from "public" for "${area.id}" in ${CONFIG_FILE}, so the area's public surface stays small.`);
      } else {
        // A named importer that has stopped importing the file: permission left lying around.
        const users = [...area.publicSeen.get(entry.file)];
        for (const pattern of entry.onlyFrom ?? []) {
          const named = matcher([pattern]);
          if (users.some(named)) continue;
          add("stale", area.id, "A public file names an importer that no longer uses it.", [`${pattern} no longer imports ${entry.file}.`], `Good news: remove it from "onlyFrom" of ${entry.file} under "public" for "${area.id}" in ${CONFIG_FILE} so it cannot quietly come back.`);
        }
      }
    }
    for (const entry of area.allowed ?? []) {
      for (const target of entry.mayImport ?? []) {
        if (area.allowedSeen.has(`${entry.from} > ${target}`)) continue;
        const only = area.publicFor.get(target);
        const nowPublic = area.publicFor.has(target) && (!only || only(entry.from));
        add(
          "stale",
          area.id,
          "An allowed crossing is no longer used.",
          [nowPublic ? `${target} is a public file of ${area.name}, so ${entry.from} needs no permission to import it.` : `${entry.from} no longer imports ${target}.`],
          `Good news: remove it from "allowed" for "${area.id}" in ${CONFIG_FILE} so it cannot quietly come back.`,
        );
      }
    }
  }

  const map = areas.map((area) => ({
    id: area.id,
    name: area.name,
    protects: area.protects ?? "",
    globs: area.files ?? [],
    files: area.list,
    public: (area.public ?? []).map((e) => ({ file: e.file, offers: e.offers, onlyFrom: e.onlyFrom ?? null, usedBy: [...(area.publicSeen.get(e.file) ?? [])].sort() })),
    allowed: (area.allowed ?? []).flatMap((e) => (e.mayImport ?? []).map((target) => ({ from: e.from, target, reason: e.reason }))),
  }));

  return {
    ok: problems.length === 0,
    problems,
    areas: map,
    stats: { files: files.length, areas: map.length, areaFiles: map.reduce((n, a) => n + a.files.length, 0), allowed: map.reduce((n, a) => n + a.allowed.length, 0), ms: Date.now() - started },
  };
}

export function formatReport(result) {
  const { stats, problems, areas } = result;
  const out = [];
  if (result.ok) {
    out.push(`Chat area walls: OK. ${stats.areas} areas, ${stats.areaFiles} files inside them, ${stats.allowed} allowed crossing${stats.allowed === 1 ? "" : "s"} left to untangle (the per-area lines below say where). Checked ${stats.files} files in ${stats.ms} ms.`);
    for (const area of areas) {
      out.push(`  ${area.name}: ${area.files.length} files, ${area.public.length} public, ${area.allowed.length} allowed crossings.`);
    }
    return out.join("\n");
  }
  out.push(`Chat area walls: ${problems.length} problem${problems.length === 1 ? "" : "s"}.`);
  out.push("");
  out.push("The chat is built in areas (Gainers, Booker Stock Club, DMs, TV, Membership and Billing and more). This check keeps");
  out.push("one area from reaching into another's inner files, so a change inside one area cannot quietly break another.");
  problems.forEach((problem, i) => {
    out.push("");
    out.push(`${i + 1}. ${problem.title}`);
    for (const line of problem.lines) out.push(`   ${line}`);
    out.push(`   How to fix: ${problem.fix}`);
  });
  out.push("");
  out.push(`The areas, their public files and every allowed crossing with its reason: ${CONFIG_FILE}`);
  out.push(`The guide: ${GUIDE}. Run it yourself: node scripts/area-walls/check.mjs`);
  return out.join("\n");
}

/** The map of every area, as text: what `--map` prints. */
export function formatMap(result) {
  const out = [];
  for (const area of result.areas) {
    out.push(`${area.name} (${area.id}): ${area.files.length} files`);
    out.push(`  Lives in: ${area.globs.join(", ")}`);
    out.push(`  Public files (${area.public.length}):`);
    for (const entry of area.public) {
      out.push(`    ${entry.file}: ${entry.offers}`);
      out.push(`      ${entry.onlyFrom ? `only for ${entry.onlyFrom.join(", ")}; ` : ""}used by ${entry.usedBy.length ? entry.usedBy.join(", ") : "nobody"}`);
    }
    out.push(`  Allowed crossings, to untangle later (${area.allowed.length}):`);
    for (const entry of area.allowed) out.push(`    ${entry.from} > ${entry.target}: ${entry.reason}`);
    out.push("");
  }
  return out.join("\n");
}

export function readConfig(root) {
  return JSON.parse(readFileSync(path.join(root, CONFIG_FILE), "utf8"));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const wantMap = args.includes("--map");
  const root = path.resolve(args.find((arg) => !arg.startsWith("--")) ?? process.cwd());
  let config;
  try {
    config = readConfig(root);
  } catch (error) {
    console.error(`Chat area walls: could not read ${CONFIG_FILE} (${error.message}). It must be valid JSON.`);
    process.exit(1);
  }
  const result = checkAreaWalls({ root, config });
  if (wantMap) console.log(formatMap(result));
  (result.ok ? console.log : console.error)(formatReport(result));
  process.exit(result.ok ? 0 : 1);
}
