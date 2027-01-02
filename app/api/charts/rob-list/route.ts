import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/auth";
import { chatOwnerAccountId } from "@/lib/chatOwner";
import { requireMarketMember } from "@/lib/marketMember";
import {
  DEFAULT_ROB_TOP_STOCKS,
  ROB_TOP_STOCKS_LIST_ID,
  normalizeRobTopStocks,
} from "@/lib/charts/robTopStocks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RobTopStocksRow = {
  symbols: string[];
  updated_at: string | null;
};

function serviceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function isListOwner(id: string) {
  const owner = chatOwnerAccountId();
  return owner !== null && id.toLowerCase() === owner;
}

async function readRobList() {
  const supabase = serviceClient();
  if (!supabase) {
    return {
      symbols: DEFAULT_ROB_TOP_STOCKS,
      updatedAt: null,
    };
  }

  const { data, error } = await supabase
    .from("chart_shared_watchlists")
    .select("symbols, updated_at")
    .eq("id", ROB_TOP_STOCKS_LIST_ID)
    .maybeSingle<RobTopStocksRow>();

  if (error) {
    console.error("[charts/rob-list] read failed", error);
    return {
      symbols: DEFAULT_ROB_TOP_STOCKS,
      updatedAt: null,
    };
  }

  return {
    symbols: normalizeRobTopStocks(data?.symbols),
    updatedAt: data?.updated_at ?? null,
  };
}

export async function GET(req: NextRequest) {
  const auth = await requireMarketMember(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: { "Cache-Control": "no-store" } });

  const canEdit = auth.via === "longboard" && auth.role === "admin" && isListOwner(auth.id);
  return NextResponse.json({ ...await readRobList(), canEdit }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!isListOwner(auth.user.id)) {
    return NextResponse.json({ error: "rob_list_editor_only" }, { status: 403 });
  }
  const supabase = serviceClient();
  if (!supabase) {
    return NextResponse.json({ error: "supabase_not_configured" }, { status: 500 });
  }

  const body = (await req.json().catch(() => null)) as { symbols?: unknown } | null;
  const symbols = normalizeRobTopStocks(body?.symbols);

  const { data, error } = await supabase
    .from("chart_shared_watchlists")
    .upsert({
      id: ROB_TOP_STOCKS_LIST_ID,
      label: "Rob's Top Stocks",
      symbols,
      updated_by: auth.user.id,
      updated_by_email: auth.user.email,
      updated_at: new Date().toISOString(),
    })
    .select("symbols, updated_at")
    .maybeSingle<RobTopStocksRow>();

  if (error) {
    console.error("[charts/rob-list] save failed", error);
    return NextResponse.json({ error: "save_failed" }, { status: 500 });
  }

  return NextResponse.json({
    canEdit: true,
    symbols: normalizeRobTopStocks(data?.symbols),
    updatedAt: data?.updated_at ?? null,
  });
}
