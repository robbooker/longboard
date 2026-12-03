// NEON-595: Lightweight feature-usage intake.
// Signed-in chat browser users send 1..10 feature keys; bots, agents, and personal API tokens are
// silently ignored (204). Only account_id and validated feature keys are stored; nothing else.
import { NextRequest, NextResponse } from "next/server";
import { canAccessChatRoom } from "@/lib/chatAccess";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import {
  CHAT_USAGE_MAX_BODY,
  ChatUsageRateLimit,
  centralUsageDay,
  filterValidUsageFeatures,
  parseChatUsageBody,
} from "@/lib/chatUsageKeys";

export const dynamic = "force-dynamic";

const limiter = new ChatUsageRateLimit();
let missingUntil = 0;
const MISSING_TABLE = new Set(["42P01", "42883", "PGRST202", "PGRST205"]);

const quiet = () => new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });

/** The request body as text, or null when it is longer than `maxBytes` or cannot be read. Stops reading at the limit. */
async function readLimitedBody(req: NextRequest, maxBytes: number): Promise<string | null> {
  const reader = req.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return new NextResponse(null, { status: 403 });
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > CHAT_USAGE_MAX_BODY) return quiet();
  if (Date.now() < missingUntil) return quiet();

  // Know who is asking before reading anything they sent.
  const auth = await requireChatUser(req).catch(() => null);
  if (!auth?.ok) return quiet();
  // Ignore bot accounts, agent tokens, and personal API tokens.
  if (auth.apiToken || auth.agent || auth.access.botRooms) return quiet();

  // Read at most CHAT_USAGE_MAX_BODY bytes; a longer body (with or without a declared length) is dropped.
  const text = await readLimitedBody(req, CHAT_USAGE_MAX_BODY);
  if (text === null) return quiet();
  const rawKeys = parseChatUsageBody(text);
  if (!rawKeys) return quiet();

  const valid = filterValidUsageFeatures(rawKeys, (room) => canAccessChatRoom(auth.access, room));
  if (!valid.length) return quiet();

  const allowedCount = limiter.take(auth.user.id, valid.length);
  if (allowedCount <= 0) return quiet();
  const features = valid.slice(0, allowedCount);

  const db = createChatAdminClient();
  if (!db) return quiet();

  try {
    const { error } = await db.rpc("record_chat_feature_usage", {
      p_account_id: auth.user.id,
      p_features: features,
      p_day: centralUsageDay(),
    });
    if (error && MISSING_TABLE.has(String(error.code))) {
      missingUntil = Date.now() + 10 * 60_000;
    }
  } catch {}

  return quiet();
}
