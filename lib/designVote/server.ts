import { NextResponse, type NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatAdmin } from "@/lib/chatRole";
import { clientIpFromHeaders } from "@/lib/clientIp";
import { createWebinarRateLimiter } from "@/lib/signupRateLimit";
import type { DesignVoteContent, DesignVoteFlags } from "./ballot";
import { designVoteContent, designVoteFlags } from "./flags";
import { designVoteLimitHash } from "./voter";

// What the vote's public routes share: who is asking, whether the vote is open to them, and the
// rate limits. The vote is public, so "who is asking" is only ever used for two things: letting an
// admin in while the vote is closed, and noting that a voter was signed in to the chat.

export const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export type DesignVoteViewer = { admin: boolean; accountId: string | null };
const NOBODY: DesignVoteViewer = { admin: false, accountId: null };

/** The chat sign-in behind this request, if there is one. Signed out, or any trouble checking: nobody. */
export async function designVoteViewer(req?: NextRequest): Promise<DesignVoteViewer> {
  try {
    const auth = await requireChatUser(req);
    // People only: an API token or an agent is not a voter's sign-in.
    if (!auth.ok || auth.apiToken || auth.agent) return NOBODY;
    return { admin: isChatAdmin(auth), accountId: auth.user.id };
  } catch {
    return NOBODY;
  }
}

export type DesignVoteRequest =
  | { ok: true; flags: DesignVoteFlags; content: DesignVoteContent; viewer: DesignVoteViewer; db: SupabaseClient }
  | { ok: false; response: NextResponse };

/** Opens a public vote route: closed to everyone but admins while DESIGN_VOTE_OPEN is false. */
export async function openDesignVoteRequest(req: NextRequest): Promise<DesignVoteRequest> {
  const flags = designVoteFlags();
  const viewer = await designVoteViewer(req);
  if (!flags.open && !viewer.admin) return { ok: false, response: json({ error: "closed" }, 403) };
  const db = createChatAdminClient();
  if (!db) return { ok: false, response: json({ error: "unavailable" }, 503) };
  return { ok: true, flags, content: designVoteContent(), viewer, db };
}

// Rate limits. Two layers, both existing house helpers:
//  1. In this server's memory (lib/signupRateLimit.ts), on every pick and entry, per address and per
//     voter. It costs nothing, and a person tapping through the vote never comes near it.
//  2. In the database (claim_open_door_code_slot, the sign-in doors' limiter, under the vote's own
//     keys), which holds across servers: how many new voters one address may start in an hour, and
//     how many draw entries it may send. It is asked once per voter and once per entry, not per pick.
// What keeps the results honest is not the limits but checkPick: a voter can only answer the pair
// they were shown, so one voter is one ballot. The limits cap how many ballots one address can cast.
// The per-address numbers are generous on purpose: many phones on one mobile network can share an
// address, and an email to the whole list brings them at once.
export const PICKS_PER_MINUTE = { ip: 300, voter: 60 };
export const ENTRIES_PER_TEN_MINUTES = { ip: 30, voter: 5 };
export const NEW_VOTERS_PER_IP_PER_HOUR = 120;
export const ENTRIES_PER_IP_PER_HOUR = 60;
const NO_GLOBAL_CAP = 1_000_000_000;

const pickLimiter = createWebinarRateLimiter({ windowMs: 60_000, ipLimit: PICKS_PER_MINUTE.ip, emailLimit: PICKS_PER_MINUTE.voter, maxKeys: 20_000 });
const entryLimiter = createWebinarRateLimiter({ windowMs: 600_000, ipLimit: ENTRIES_PER_TEN_MINUTES.ip, emailLimit: ENTRIES_PER_TEN_MINUTES.voter });

/** The in-memory limit. False when this address or this voter is going too fast. */
export function withinDesignVoteLimit(kind: "pick" | "entry", req: NextRequest, voterId: string): boolean {
  return (kind === "pick" ? pickLimiter : entryLimiter).checkAndConsume(clientIpFromHeaders(req.headers), voterId).ok;
}

/**
 * The database limit, per address. False only when the limiter says this address has used its
 * hour's allowance; when the limiter cannot answer, the request goes through (as the newsletter
 * sign-up does), so a limiter fault never stops a voter.
 */
export async function claimDesignVoteSlot(db: Pick<SupabaseClient, "rpc">, kind: "ballot" | "entry", req: NextRequest): Promise<boolean> {
  const ipHash = designVoteLimitHash("ip", clientIpFromHeaders(req.headers));
  if (!ipHash) return true;
  try {
    const { data } = await db.rpc("claim_open_door_code_slot", {
      p_door: `design-vote-${kind}`,
      p_ip_hash: ipHash,
      p_ip_limit: kind === "ballot" ? NEW_VOTERS_PER_IP_PER_HOUR : ENTRIES_PER_IP_PER_HOUR,
      p_global_limit: NO_GLOBAL_CAP,
      p_window_seconds: 3600,
    });
    return data !== "ip_rate_limited";
  } catch {
    return true;
  }
}
