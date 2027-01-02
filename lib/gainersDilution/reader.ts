import { enabled } from "./config";
import type { SupabaseClient } from "@supabase/supabase-js";
import { secUrl, type DilutionView } from "../chatGainersDilution";
import { askPedroAi } from "../pedro/commands";
import { polygonGet } from "../polygon/client";
import {
  deterministic,
  plainText,
  SecBlocked,
  secRead,
  selectDocuments,
  submissions,
  windows,
  type Document,
} from "./edgar";
import { adjust, instructions, verify, type Split } from "./verify";

export type Candidate = {
  ticker: string;
  read_at: string | null;
  newest_filing_at: string | null;
  attempts: number;
  status: string | null;
  reader?: string | null;
  filed_view?: DilutionView | null;
  splits?: Split[] | null;
  splits_checked_at?: string | null;
};
const table = "chat_gainers_dilution";
async function splits(ticker: string) {
  const result = await polygonGet<{ results?: Split[]; next_url?: string }>(
    `/v3/reference/splits?ticker=${encodeURIComponent(ticker)}&limit=1000`,
  );
  return result.next_url || !Array.isArray(result.results) ? null : result.results;
}
const services = { read: secRead, ask: askPedroAi, splits };

export async function readTicker(db: SupabaseClient, row: Candidate, today: string, io = services) {
  if (!enabled()) return "off";
  const { ticker } = row;
  const facts = await db.from("chat_gainers_facts").select("ticker").eq("ticker", ticker).maybeSingle();
  if (facts.error || !facts.data) return "skipped";
  const checked_at = new Date().toISOString();
  const save = async (values: Record<string, unknown>) => {
    const { error } = await db.from(table).upsert({ ticker, checked_at, read_at: new Date().toISOString(), ...values });
    if (error) throw new Error("Could not save reading");
  };
  const update = async (values: Record<string, unknown>) => {
    const { error } = await db
      .from(table)
      .update({ checked_at, ...values })
      .eq("ticker", ticker);
    if (error) throw new Error("Could not save check");
  };
  // Always apply the entire history to original terms, including cached future executions.
  async function refreshSplits(original?: DilutionView | null) {
    const cached = row.splits_checked_at && Date.now() - Date.parse(row.splits_checked_at) < 86400000;
    const splits = cached ? (row.splits ?? null) : await io.splits(ticker).catch(() => null);
    const view = original ? structuredClone(original) : undefined;
    if (view) adjust(view, splits ?? row.splits ?? null, today);
    // A failed read is not remembered: the next check asks again instead of hiding the lines for a day.
    const stamp = cached ? row.splits_checked_at : splits ? checked_at : (row.splits_checked_at ?? null);
    return { splits: splits ?? row.splits ?? null, splits_checked_at: stamp, ...(view && { view }) };
  }
  try {
    const list = await submissions(ticker, io.read);
    const newest = list[0]?.accepted ?? null;
    if (
      row.status !== "failed" &&
      row.read_at &&
      !(row.reader === "capped" && new Date(row.read_at).toISOString().slice(0, 10) < checked_at.slice(0, 10)) &&
      Date.now() - Date.parse(row.read_at) < 7 * 86400000 &&
      (!newest || (row.newest_filing_at && Date.parse(newest) <= Date.parse(row.newest_filing_at)))
    ) {
      await update({ attempts: 0, ...(await refreshSplits(row.filed_view)) });
      return "unchanged";
    }
    const docs: Document[] = [];
    for (const f of selectDocuments(list, today)) docs.push({ ...f, text: plainText(await io.read(f.url)) });
    const view = deterministic(list, docs, today);
    // Seeds guide extraction. Only a verified announcement becomes a chart marker.
    const seeds = view.deals.map((d) => d.url);
    view.deals = [];
    const excerpts = windows(docs);
    const max = Number(process.env.GAINERS_DILUTION_DAILY_MAX ?? 60);
    let reader = "deterministic";
    if (excerpts.length && Number.isSafeInteger(max) && max > 0) {
      const { data, error } = await db.rpc("reserve_gainers_dilution", { p_max: max });
      if (error) throw new Error("Budget unavailable");
      if (data === true) {
        reader = "ai";
        const input = JSON.stringify({
          today,
          documents: excerpts.map((d) => ({ ...d, possibleOffering: seeds.includes(d.url) })),
        });
        console.info("gainers-dilution", {
          ticker,
          documents: excerpts.length,
          characters: excerpts.reduce((n, d) => n + d.text.length, 0),
        });
        const raw = await io.ask(input, instructions, AbortSignal.timeout(35000), false);
        if (!raw) throw new Error("No model answer");
        verify(
          view,
          raw,
          docs.filter((d) => excerpts.some((e) => e.url === d.url)),
          today,
        );
      } else reader = "capped";
    }

    const items = [...view.flags, ...view.warrants, ...view.deals];
    if (items.some((i) => !secUrl(i.url))) throw new Error("Invalid filing");
    const status = items.length ? "ok" : "none";
    await save({
      filed_view: view,
      ...(await refreshSplits(view)),
      status,
      attempts: 0,
      reader,
      as_of: view.asOf || null,
      newest_filing_at: newest,
    });
    return status;
  } catch (error) {
    const blocked = error instanceof SecBlocked;
    if (blocked) {
      // A partial upsert leaves the existing daily reservation count intact.
      const marker = await db.from("chat_gainers_dilution_daily").upsert({
        day: new Date().toISOString().slice(0, 10),
        blocked_until: new Date(Date.now() + 15 * 60000).toISOString(),
      });
      if (marker.error) throw new Error("Could not record SEC backoff");
    }
    const attempts = row.attempts + 1;
    if (row.status === "ok" || row.status === "none") {
      await update({ attempts });
    } else {
      await save({ view: { asOf: "", flags: [], warrants: [], deals: [] }, status: "failed", attempts });
    }
    return blocked ? "blocked" : "failed";
  }
}
