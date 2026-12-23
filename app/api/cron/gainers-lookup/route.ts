import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { gainersLookupLists, saveGainersBorrow, saveGainersFacts, saveGainersIb } from "@/lib/chatGainersLookup";
import { ibForTickers } from "@/lib/chatGainersIbDb";
import { ftpGetNode } from "@/lib/gainersIbFtp";
import { runGainersLookup } from "@/lib/gainersLookupServer";
import { createLookupStore, serverLookupEnv } from "@/lib/gainersLookupStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A run stops starting new work after 45 seconds; the rest is room for what is in flight (a TradeZero
// offer can take 20 seconds, Interactive Brokers' file a minute). The lease outlasts this (330 s).
export const maxDuration = 300;

/**
 * #664: the Gainers Table lookups (company facts, TradeZero borrow cost, Interactive Brokers' file),
 * every minute. Does nothing unless GAINERS_LOOKUP_ON_SERVER is "1"; the rules are in
 * lib/gainersLookupServer.ts. It only ever asks TradeZero for a price.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`)
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const headers = { "Cache-Control": "no-store" };
  if (!serverLookupEnv().on) return NextResponse.json({ ran: false, why: "off" }, { headers });
  const db = createChatAdminClient();
  if (!db) return NextResponse.json({ ran: false, why: "unavailable" }, { headers });
  const result = await runGainersLookup({
    store: createLookupStore(db),
    // The float is read too (#466), as the desktop lookup asks with ?float=1.
    lists: (day, now) => gainersLookupLists(db, day, now, { float: true }),
    saveFacts: async (facts) => (await saveGainersFacts(db, facts)).saved,
    saveBorrow: (day, borrow) => saveGainersBorrow(db, day, borrow),
    saveIb: (ib) => saveGainersIb(db, ib),
    ibFor: (tickers) => ibForTickers(db, tickers),
    ftpGet: ftpGetNode,
  });
  return NextResponse.json(result, { headers });
}
