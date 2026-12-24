// Copies a task list saved from the old "Rob's Week" site into the chat's Tasks (public.chat_tasks)
// for one member. Not run by any migration or deploy.
//
//   node --env-file=.env.local scripts/tasks/import-from-do.mjs <list.json> <account id>           (dry run: prints the plan, writes nothing)
//   node --env-file=.env.local scripts/tasks/import-from-do.mjs <list.json> <account id> --apply   (writes)
//
// <list.json> is the old site's document: {"version": n, "items": [{id, title, kind, done, week, order, doneAt?}]}.
// <account id> is the member's chat account id (for the owner, the value of CHAT_OWNER_ACCOUNT_ID).
// Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, and migration
// 20270131120000_chat_tasks.sql applied. Safe to run again: a task whose title and week are already
// on the member's list is skipped. The file is only read; nothing is sent anywhere but the database.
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

/**
 * What an import would do. `doc` is the old site's document, `existing` the member's rows already
 * in chat_tasks ({title, week}). Returns the rows to insert, what was skipped as already there (or
 * twice in the file), and what could not be read, each with its reason.
 */
export function planImport(doc, accountId, existing = []) {
  if (!UUID.test(String(accountId ?? ""))) throw new Error("the account id must be a chat account id (a UUID)");
  const items = doc && typeof doc === "object" && Array.isArray(doc.items) ? doc.items : null;
  if (!items) throw new Error('the file must be the old site\'s document: {"version": n, "items": [...]}');
  const have = new Set(existing.map((row) => sameTask(row.title, String(row.week).slice(0, 10))));
  const insert = [];
  const duplicates = [];
  const invalid = [];
  for (const item of items) {
    const title = tidy(item?.title);
    const week = typeof item?.week === "string" ? item.week : "";
    if (!title || title.length > TITLE_MAX) { invalid.push({ title: title.slice(0, 60), week, reason: "title must be 1 to 300 characters" }); continue; }
    if (!isMonday(week)) { invalid.push({ title, week, reason: "week is not a Monday (YYYY-MM-DD)" }); continue; }
    const key = sameTask(title, week);
    if (have.has(key)) { duplicates.push({ title, week }); continue; }
    have.add(key);
    const done = item.done === true;
    const doneAt = done && Number(item.doneAt) > 0 ? new Date(Number(item.doneAt)).toISOString() : null;
    const order = Number(item.order);
    insert.push({
      account_id: String(accountId).toLowerCase(),
      title,
      kind: item.kind === "project" ? "project" : "small",
      done,
      done_at: done ? (doneAt ?? new Date().toISOString()) : null,
      week,
      position: Number.isSafeInteger(order) && order > 0 ? order : 0,
    });
  }
  return { insert, duplicates, invalid };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const [file, accountId] = args.filter((arg) => !arg.startsWith("--"));
  if (!file || !accountId) {
    console.error("Usage: node --env-file=.env.local scripts/tasks/import-from-do.mjs <list.json> <account id> [--apply]");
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
  const current = await db.from("chat_tasks").select("title,week").eq("account_id", accountId).limit(5000);
  if (current.error) throw new Error(`read the member's tasks: ${current.error.message}`);

  const plan = planImport(doc, accountId, current.data ?? []);
  console.log(`${Array.isArray(doc.items) ? doc.items.length : 0} in the file. To add: ${plan.insert.length}. Already there: ${plan.duplicates.length}. Not readable: ${plan.invalid.length}.`);
  for (const row of plan.insert) console.log(`  add   ${row.week}  ${row.kind.padEnd(7)}  ${row.done ? "[done] " : ""}${row.title}`);
  for (const row of plan.duplicates) console.log(`  skip  ${row.week}  already there: ${row.title}`);
  for (const row of plan.invalid) console.log(`  skip  ${row.week || "(no week)"}  ${row.reason}: ${row.title}`);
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
