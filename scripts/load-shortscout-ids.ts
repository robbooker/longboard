import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { normalizeEmail } from "../lib/memberAccess";

const columns = "email,user_id,user_level,full_name,display_name,email_confirmed,created_at";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

/** Member data never sits inside a repository, this one or any other. */
export function externalFile(path: string) {
  const inRepository = (file: string) => {
    for (let folder = dirname(file); ; folder = dirname(folder)) {
      if (existsSync(join(folder, ".git"))) return true;
      if (folder === dirname(folder)) return false;
    }
  };
  const file = realpathSync(path);
  if (inRepository(resolve(path)) || inRepository(file) || !statSync(file).isFile()) throw Error("invalid_file");
  return file;
}

function records(text: string) {
  const rows: string[][] = [];
  let row: string[] = [],
    field = "",
    quoted = false,
    closed = false;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? "\n";
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (c === "," || c === "\n" || c === "\r") {
      row.push(field);
      field = "";
      closed = false;
      if (c !== ",") {
        if (row.length > 1 || row[0]) rows.push(row);
        row = [];
        if (c === "\r" && text[i + 1] === "\n") i++;
      }
    } else if (closed) throw Error("invalid_csv");
    else if (c === '"' && !field) quoted = true;
    else if (c === '"') throw Error("invalid_csv");
    else field += c;
  }
  if (quoted || rows.shift()?.join(",") !== columns || rows.some((r) => r.length !== 7))
    throw Error("invalid_csv");
  return rows;
}

export async function loadIds(db: SupabaseClient, text: string, apply = false) {
  const rows = records(text.replace(/^\uFEFF/, ""));
  const counts = {
    rows: rows.length,
    unconfirmed: 0,
    invalid: 0,
    ambiguous: 0,
    missing: 0,
    conflicts: 0,
    unchanged: 0,
    eligible: 0,
    written: 0,
  };
  const ids = new Map<string, Set<string>>(),
    owners = new Map<string, Set<string>>();
  for (const row of rows) {
    const email = normalizeEmail(row[0]),
      id = row[1].trim().toLowerCase();
    if (!/^(true|t|yes|1)$/i.test(row[5].trim())) {
      counts.unconfirmed++;
      continue;
    }
    if (!email || /[(),"\\]/.test(email) || !uuid.test(id)) {
      counts.invalid++;
      continue;
    }
    ids.set(email, (ids.get(email) ?? new Set()).add(id));
    owners.set(id, (owners.get(id) ?? new Set()).add(email));
  }
  const pairs: [string, string][] = [];
  for (const [email, set] of ids) {
    const [id] = set;
    if (set.size !== 1 || owners.get(id)?.size !== 1) {
      counts.ambiguous++;
      continue;
    }
    pairs.push([email, id]);
  }
  for (let i = 0; i < pairs.length; i += 40) {
    const batch = pairs.slice(i, i + 40);
    const [people, assigned] = await Promise.all([
      db
        .from("member_people")
        .select("id,email,shortscout_id")
        .in(
          "email",
          batch.map(([email]) => email),
        ),
      db
        .from("member_people")
        .select("id,shortscout_id")
        .in(
          "shortscout_id",
          batch.map(([, id]) => id),
        ),
    ]);
    if (people.error || assigned.error) throw Error("lookup_failed");
    for (const [email, id] of batch) {
      const person = people.data.find((p) => p.email === email);
      if (assigned.data.some((p) => p.shortscout_id === id && p.id !== person?.id)) {
        counts.conflicts++;
        continue;
      }
      if (!person) {
        counts.missing++;
        continue;
      }
      if (person.shortscout_id === id) {
        counts.unchanged++;
        continue;
      }
      if (person.shortscout_id) {
        counts.conflicts++;
        continue;
      }
      counts.eligible++;
      if (!apply) continue;
      const result = await db
        .from("member_people")
        .update({ shortscout_id: id })
        .eq("id", person.id)
        .eq("email", email)
        .is("shortscout_id", null)
        .select("id");
      if (result.error && result.error.code !== "23505") throw Error("update_failed");
      if (result.data?.length === 1) counts.written++;
      else counts.conflicts++;
    }
  }
  return counts;
}

async function main(args: string[]) {
  const paths = args.filter((a) => !a.startsWith("--"));
  if (
    paths.length !== 1 ||
    args.length > 2 ||
    args.some((a) => a.startsWith("--") && !["--apply", "--dry-run"].includes(a))
  )
    throw Error("arguments");
  const text = readFileSync(externalFile(paths[0]), "utf8");
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  console.log(JSON.stringify(await loadIds(db, text, args.includes("--apply"))));
}
if (require.main === module)
  main(process.argv.slice(2)).catch(() => {
    console.error(JSON.stringify({ errors: 1 }));
    process.exitCode = 1;
  });
