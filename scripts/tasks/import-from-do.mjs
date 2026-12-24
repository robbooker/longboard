// Copies a task list saved from the old "Rob's Week" site into the chat's Tasks (public.chat_tasks)
// for one member. Not run by any migration or deploy.
//
//   node --env-file=.env.local scripts/tasks/import-from-do.mjs <list.json> <account id>           (dry run: prints the plan, writes nothing)
//   node --env-file=.env.local scripts/tasks/import-from-do.mjs <list.json> <account id> --apply   (writes)
//   ... --include-finished   also brings the tasks already checked off (left out by default)
//
// <list.json> is the old site's document: {"version": n, "items": [{id, title, kind, done, week, order, doneAt?}]}.
// <account id> is the member's chat account id (for the owner, the value of CHAT_OWNER_ACCOUNT_ID).
// Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, and migration
// 20270131120000_chat_tasks.sql applied. Safe to run again: a task whose title and week are already
// on the member's list is skipped. The old order is kept. The file is only read; nothing is sent anywhere but the database.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TITLE_MAX = 300;

const tidy = (value) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");
const isMonday = (value) => {
  if (typeof value !== "string" || !DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value && date.getUTCDay() === 1;
};
const sameTask = (title, week) => `${week}\n${tidy(title).toLowerCase()}`;

const OPEN_LIMIT = 500;

/**
 * Positions that keep the old site's order. Its `order` values are kept as they are when every
 * one is a positive whole number (its usual millisecond stamps). If any is not (a fraction, zero,
 * a negative, text, missing), every item is ranked instead: same relative order, positions 1, 2, 3…
 * (a higher position shows first, as a higher `order` did; items with no usable order go last,
 * in file order).
 */
export function importPositions(items) {
  const orders = items.map((item) => (typeof item?.order === "number" && Number.isFinite(item.order) ? item.order : typeof item?.order === "string" && item.order.trim() !== "" && Number.isFinite(Number(item.order)) ? Number(item.order) : null));
  if (orders.every((order) => order !== null && Number.isSafeInteger(order) && order > 0)) return orders;
  // Lowest first: no usable order (latest in the file lowest), then by order; ties keep file order (earlier is higher).
  const ranked = items.map((_, index) => index).sort((a, b) => {
    const x = orders[a], y = orders[b];
    if (x === null || y === null) return x === y ? b - a : x === null ? -1 : 1;
    return x - y || b - a;
  });
  const positions = Array(items.length);
  ranked.forEach((index, rank) => { positions[index] = rank + 1; });
  return positions;
}

/**
 * What an import would do. `doc` is the old site's document, `existing` the member's rows already
 * in chat_tasks ({title, week, done}). Finished tasks are left out unless `includeFinished`. Returns
 * the rows to insert, what was skipped (already there or twice in the file; finished; not
 * readable, each with its reason), and `overLimit` when the open tasks would pass 500.
 */
export function planImport(doc, accountId, existing = [], { includeFinished = false } = {}) {
  if (!UUID.test(String(accountId ?? ""))) throw new Error("the account id must be a chat account id (a UUID)");
  const items = doc && typeof doc === "object" && Array.isArray(doc.items) ? doc.items : null;
  if (!items) throw new Error('the file must be the old site\'s document: {"version": n, "items": [...]}');
  const have = new Set(existing.map((row) => sameTask(row.title, String(row.week).slice(0, 10))));
  const positions = importPositions(items);
  const insert = [];
  const duplicates = [];
  const finished = [];
  const invalid = [];
  items.forEach((item, index) => {
    const title = tidy(item?.title);
    const week = typeof item?.week === "string" ? item.week : "";
    if (!title || title.length > TITLE_MAX) { invalid.push({ title: title.slice(0, 60), week, reason: "title must be 1 to 300 characters" }); return; }
    if (!isMonday(week)) { invalid.push({ title, week, reason: "week is not a Monday (YYYY-MM-DD)" }); return; }
    const done = item.done === true;
    if (done && !includeFinished) { finished.push({ title, week }); return; }
    const key = sameTask(title, week);
    if (have.has(key)) { duplicates.push({ title, week }); return; }
    have.add(key);
    const doneAt = done && Number(item.doneAt) > 0 ? new Date(Number(item.doneAt)).toISOString() : null;
    insert.push({
      account_id: String(accountId).toLowerCase(),
      title,
      kind: item.kind === "project" ? "project" : "small",
      done,
      done_at: done ? (doneAt ?? new Date().toISOString()) : null,
      week,
      position: positions[index],
    });
  });
  const open = existing.filter((row) => row.done !== true).length + insert.filter((row) => !row.done).length;
  return { insert, duplicates, finished, invalid, overLimit: open > OPEN_LIMIT ? open : 0 };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const includeFinished = args.includes("--include-finished");
  const [file, accountId] = args.filter((arg) => !arg.startsWith("--"));
  if (!file || !accountId) {
    console.error("Usage: node --env-file=.env.local scripts/tasks/import-from-do.mjs <list.json> <account id> [--apply] [--include-finished]");
    process.exit(1);
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
    process.exit(1);
  }
  const doc = JSON.parse(await readFile(file, "utf8"));
  const { createClient } = await import("@supabase/supabase-js");
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  const account = await db.from("chat_accounts").select("id").eq("id", accountId).maybeSingle();
  if (account.error) throw new Error(`read the account: ${account.error.message}`);
  if (!account.data) throw new Error("no chat account has that id");
  // Every row the member has, a page at a time (the database API hands back at most 1,000 a call).
  const current = [];
  for (let from = 0; ; from += 1000) {
    const page = await db.from("chat_tasks").select("title,week,done").eq("account_id", accountId).order("id", { ascending: true }).range(from, from + 999);
    if (page.error) throw new Error(`read the member's tasks: ${page.error.message}`);
    current.push(...page.data);
    if (page.data.length < 1000) break;
  }

  const plan = planImport(doc, accountId, current, { includeFinished });
  console.log(`${Array.isArray(doc.items) ? doc.items.length : 0} in the file. To add: ${plan.insert.length}. Already there: ${plan.duplicates.length}. Finished, left out: ${plan.finished.length}. Not readable: ${plan.invalid.length}.`);
  for (const row of plan.insert) console.log(`  add   ${row.week}  ${row.kind.padEnd(7)}  ${row.done ? "[done] " : ""}${row.title}`);
  for (const row of plan.duplicates) console.log(`  skip  ${row.week}  already there: ${row.title}`);
  for (const row of plan.finished) console.log(`  skip  ${row.week}  finished (add --include-finished to bring it): ${row.title}`);
  for (const row of plan.invalid) console.log(`  skip  ${row.week || "(no week)"}  ${row.reason}: ${row.title}`);
  if (plan.overLimit) throw new Error(`that would make ${plan.overLimit} unfinished tasks; the limit is ${OPEN_LIMIT}. Nothing was written.`);
  if (!apply) {
    console.log("Dry run: nothing was written. Run again with --apply to add them.");
    return;
  }
  if (!plan.insert.length) {
    console.log("Nothing to add.");
    return;
  }
  const written = await db.from("chat_tasks").insert(plan.insert).select("id");
  if (written.error) throw new Error(`add the tasks: ${written.error.message}`);
  console.log(`Added ${written.data.length} tasks.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
