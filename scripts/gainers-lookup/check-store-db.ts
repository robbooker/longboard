// #664: a by-hand check of the server job's database store (lib/gainersLookupStore.ts) against a REAL
// Supabase project: the lease, the two one-statement TradeZero day updates, and a borrow claim with its
// duplicate. Not part of CI. It runs only against the PREVIEW project and refuses anything else.
//
// It asks TradeZero, DilutionTracker and IB nothing; it only reads and writes the job's two tables
// (chat_gainers_lookup_state, chat_gainers_lookup_work). It uses a day far in the future for its rows,
// removes every row it wrote, and puts the state row back exactly as it found it.
//
// Usage (the migration 20270129120000 must be applied to the preview project first):
//   GAINERS_CHECK_PROJECT_REF=mtcxfsajnlpyxohkhofr \
//   GAINERS_CHECK_SUPABASE_URL=https://mtcxfsajnlpyxohkhofr.supabase.co \
//   GAINERS_CHECK_SERVICE_ROLE_KEY=... \
//   node --import tsx scripts/gainers-lookup/check-store-db.ts
// The key is never printed. Exit code 0: every check passed; 1: one failed; 2: refused to run.
import { createClient } from "@supabase/supabase-js";
import { createLookupStore } from "../../lib/gainersLookupStore";

const PREVIEW_REF = "mtcxfsajnlpyxohkhofr";
const ref = (process.env.GAINERS_CHECK_PROJECT_REF ?? "").trim();
const url = (process.env.GAINERS_CHECK_SUPABASE_URL ?? "").trim();
const key = (process.env.GAINERS_CHECK_SERVICE_ROLE_KEY ?? "").trim();

function refuse(why: string): never {
  console.error(`Refused: ${why}. Nothing was read or written.`);
  process.exit(2);
}
if (ref !== PREVIEW_REF) refuse(`GAINERS_CHECK_PROJECT_REF must be the preview project (${PREVIEW_REF})`);
let host = "";
try {
  host = new URL(url).host;
} catch {
  refuse("GAINERS_CHECK_SUPABASE_URL isn't an address");
}
if (!host.startsWith(`${PREVIEW_REF}.`) || !url.includes(PREVIEW_REF)) refuse("GAINERS_CHECK_SUPABASE_URL isn't the preview project's address");
if (!key) refuse("GAINERS_CHECK_SERVICE_ROLE_KEY isn't set");

const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const store = createLookupStore(db);
// Days no real run will ever use.
const DAY = "2099-01-05";
const OTHER_DAY = "2099-01-06";
const TICKER = "ZZCHECK";
const A = "check-store-db-a";
const B = "check-store-db-b";

let failed = 0;
function check(name: string, pass: boolean, detail = "") {
  if (!pass) failed++;
  console.log(`${pass ? "pass" : "FAIL"}  ${name}${!pass && detail ? ` (${detail})` : ""}`);
}
const rejects = async (run: () => Promise<unknown>) => {
  try {
    await run();
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : "failed";
  }
};
const stateRow = async () => {
  const { data, error } = await db.from("chat_gainers_lookup_state").select("*").eq("id", true).maybeSingle();
  if (error || !data) throw new Error("the state row can't be read (is the migration applied?)");
  return data as Record<string, unknown>;
};
const setState = async (patch: Record<string, unknown>) => {
  const { error } = await db.from("chat_gainers_lookup_state").update(patch).eq("id", true);
  if (error) throw new Error("the state row can't be written");
};
const removeRows = async () => {
  const { error } = await db.from("chat_gainers_lookup_work").delete().in("day", [DAY, OTHER_DAY]);
  return !error;
};

async function main() {
  const found = await stateRow().catch((error: Error) => refuse(error.message));
  const heldUntil = typeof found.lease_until === "string" ? Date.parse(found.lease_until) : NaN;
  if (Number.isFinite(heldUntil) && heldUntil > Date.now()) refuse("a run holds the lease right now; try again in a few minutes");

  try {
    // --- The lease.
    check("lease: taken when nobody holds it", (await store.lease(A, 120)) === true);
    check("lease: a second holder is refused", (await store.lease(B, 120)) === false);
    check("lease: the row names the first holder", (await stateRow()).lease_holder === A);
    await store.release(B);
    check("release: someone else's release changes nothing", (await stateRow()).lease_holder === A);
    await store.release(A);
    const released = await stateRow();
    check("release: the holder's release frees it", released.lease_holder === null && released.lease_until === null);
    check("lease: taken again after the release", (await store.lease(B, 120)) === true);
    const leased = await store.state();
    check("lease: taking it notes the run (lastRunAt)", !!leased && leased.lastRunAt !== null && Math.abs(Date.now() - leased.lastRunAt) < 120_000);
    await store.release(B);

    // --- Take the day (the job's TradeZero day).
    await setState({ borrow_server_day: null, borrow_desktop_day: null });
    check("take the day: lands when it wasn't handed back", (await store.claimBorrowDay(DAY)) === true);
    check("take the day: written down", (await store.state())?.borrowServerDay === DAY);

    // --- Hand-back. last_run_at is "just now" (the lease above).
    check("hand-back: changes nothing when a run took the lease since", (await store.handBackBorrow(DAY, Date.now() - 600_000)) === false);
    check("hand-back: nothing written then", (await store.state())?.borrowDesktopDay === null);
    check("hand-back: lands when no run took the lease since", (await store.handBackBorrow(DAY, Date.now() + 600_000)) === true);
    check("hand-back: written down", (await store.state())?.borrowDesktopDay === DAY);
    check("take the day: changes nothing once the day was handed back", (await store.claimBorrowDay(DAY)) === false);
    check("take the day: another day still lands", (await store.claimBorrowDay(OTHER_DAY)) === true && (await store.state())?.borrowServerDay === OTHER_DAY);
    await setState({ borrow_desktop_day: null });
    check("hand-back: with no condition it always lands", (await store.handBackBorrow(OTHER_DAY, null)) === true && (await store.state())?.borrowDesktopDay === OTHER_DAY);
    await setState({ last_run_at: null, borrow_desktop_day: null });
    check("hand-back: lands when no run ever took the lease", (await store.handBackBorrow(DAY, Date.now() - 600_000)) === true);

    // --- A borrow claim and its duplicate.
    check("claim: a ticker is written down", (await rejects(() => store.claim(DAY, "borrow", TICKER))) === "");
    const again = await rejects(() => store.claim(DAY, "borrow", TICKER));
    check("claim: a second claim of the same ticker is refused (23505)", again === "already claimed by another run", again);
    check("claim: the same ticker on another day is its own row", (await rejects(() => store.claim(OTHER_DAY, "borrow", TICKER))) === "");
    await store.saveWork(DAY, "borrow", TICKER, { result: { kind: "borrow", ticker: TICKER, status: "error" }, posted: true, done: true });
    const rows = (await store.work(DAY)) ?? [];
    const row = rows.find((w) => w.kind === "borrow" && w.ticker === TICKER);
    check("work: the row reads back with its result", rows.length === 1 && !!row && row.posted && row.done && row.result?.status === "error");
    await store.saveWork(DAY, "facts", TICKER, { tries: 2, nextTryAt: Date.parse("2099-01-05T15:10:00Z"), lastTriedAt: Date.parse("2099-01-05T15:00:00Z"), done: false });
    const facts = ((await store.work(DAY)) ?? []).find((w) => w.kind === "facts");
    check("work: a facts try reads back with its times", !!facts && facts.tries === 2 && facts.nextTryAt === Date.parse("2099-01-05T15:10:00Z") && !facts.done);
  } catch (error) {
    check("no check threw", false, error instanceof Error ? error.message : "failed");
  } finally {
    // Every row this wrote goes, and the state row is put back as it was found.
    const removed = await removeRows();
    const left = removed ? [...((await store.work(DAY)) ?? [{}]), ...((await store.work(OTHER_DAY)) ?? [{}])].length : -1;
    check("clean-up: every row this wrote is removed", removed && left === 0);
    const { id: _id, created_at: _created, ...rest } = found;
    const restored = await setState(rest).then(
      async () => JSON.stringify(await stateRow()) === JSON.stringify(found),
      () => false,
    );
    check("clean-up: the state row is as it was found", restored);
  }

  console.log(failed ? `${failed} check(s) FAILED` : "all checks passed");
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(`FAIL  ${error instanceof Error ? error.message : "failed"}`);
  process.exit(1);
});
