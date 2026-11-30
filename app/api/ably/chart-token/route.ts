import { randomUUID } from "node:crypto";
import { createHttpClient, type TokenDetails } from "@ably/pubsub-server";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TICKER_PATTERN = /^[A-Z][A-Z0-9.]{0,9}$/;
const VIEWER_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function sanitizeTicker(input: string | null): string | null {
  if (!input) return null;
  const ticker = input.trim().toUpperCase();
  return TICKER_PATTERN.test(ticker) ? ticker : null;
}

function sanitizeViewerId(input: string | null): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  return VIEWER_ID_PATTERN.test(trimmed) ? trimmed.toLowerCase() : null;
}

async function resolveChartClientId(
  request: NextRequest,
  viewerId: string | null,
): Promise<string> {
  try {
    const auth = await getCurrentUser(request);
    if (auth.ok) return `chart-user-${auth.user.id}`;
  } catch {
    // /lab/chart is reachable without a Supabase session; fall back to the per-browser viewer id.
  }
  return `chart-anon-${viewerId ?? randomUUID()}`;
}

export async function GET(request: NextRequest) {
  const ticker = sanitizeTicker(request.nextUrl.searchParams.get("symbol"));
  const resolution = request.nextUrl.searchParams.get("res") ?? "1m";
  const rawViewerId = request.nextUrl.searchParams.get("viewerId");
  const viewerId = sanitizeViewerId(rawViewerId);

  if (!ticker) {
    return NextResponse.json(
      { error: "invalid_symbol" },
      { status: 400 },
    );
  }

  if (resolution !== "1m") {
    return NextResponse.json(
      { error: "unsupported_resolution" },
      { status: 400 },
    );
  }

  if (rawViewerId !== null && rawViewerId.trim().length > 0 && !viewerId) {
    return NextResponse.json(
      { error: "invalid_viewer_id" },
      { status: 400 },
    );
  }

  const apiKey = process.env.ABLY_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "ably_not_configured" },
      { status: 503 },
    );
  }

  const channel = `private:chart:${ticker}:1m`;
  const clientId = await resolveChartClientId(request, viewerId);
  let tokenDetails: TokenDetails;
  try {
    const http = createHttpClient({ key: apiKey });
    tokenDetails = await http.auth.requestToken({
      clientId,
      capability: { [channel]: ["subscribe"] },
      ttl: 10 * 60 * 1000,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: `ably_token_request_failed: ${message}` },
      { status: 502 },
    );
  }

  return NextResponse.json(tokenDetails, {
    headers: { "cache-control": "private, no-store" },
  });
}
