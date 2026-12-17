import { after, type NextRequest } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { clientIpFromHeaders } from "@/lib/members/join";
import { tvAccess, tvAudience, tvJson } from "@/lib/tv/server";
import { subscribeToTv, supabaseTvSubscriberStore } from "@/lib/tv/subscribe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_CHARS = 2000;

/**
 * Rob Booker TV: sign up for an email when a new episode comes out. Body { email, source, tv_hp }.
 * Answers { ok: true } for every well-formed address (see lib/tv/subscribe.ts); 400 for a bad one,
 * 429 when this address or this email tried too often. Members-only TV: members only.
 * The confirm email goes after the answer (after()), so the answer takes the same time either way.
 */
export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return tvJson({ ok: false, error: "origin_not_allowed", message: "Something went wrong. Please try again." }, 403);
  if (tvAudience() === "members") {
    const access = await tvAccess(req, "members");
    if (!access.ok) return access.response;
  }
  const raw = (await req.text().catch(() => "")).slice(0, MAX_BODY_CHARS);
  let body: unknown = null;
  try {
    body = JSON.parse(raw);
  } catch {
    body = null;
  }
  const db = createChatAdminClient();
  const reply = await subscribeToTv(body, clientIpFromHeaders(req.headers), { store: db ? supabaseTvSubscriberStore(db) : null, defer: (task) => after(task) });
  return tvJson(reply.body, reply.status);
}
