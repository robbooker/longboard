import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/auth";
import { isOwnerProtectedFrom, OWNER_PROTECTED_MESSAGE } from "@/lib/chatOwner";
import { forgetChatUser } from "@/lib/chatSessionCache";
import { removeStageMembersAfterResponse, stageMemberIdOf } from "@/lib/chatStageRemove";
import { plainErrorBody } from "@/lib/plainError";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return null;

  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { id } = await params;
  if (id === auth.user.id) {
    return NextResponse.json({ error: "cannot_delete_self" }, { status: 400 });
  }

  if (isOwnerProtectedFrom(id, auth.user.id)) {
    return NextResponse.json({ error: "owner_protected", message: OWNER_PROTECTED_MESSAGE }, { status: 403 });
  }

  const admin = adminClient();
  if (!admin) {
    return NextResponse.json({ error: "server_misconfigured" }, { status: 500 });
  }

  // #522: who they are in chat, read before the account goes (nothing is read unless live video is set up).
  const stageMember = await stageMemberIdOf(id);
  // Read before the account goes: their Boardroom product label in the member directory goes with it.
  let email: string | null = null;
  try {
    const { data } = await admin.from("profiles").select("email").eq("id", id).maybeSingle();
    email = data?.email ?? null;
  } catch {}
  const { error: deleteErr } = await admin.auth.admin.deleteUser(id);
  if (deleteErr) {
    return NextResponse.json(plainErrorBody("admin/users/[id]", "delete_failed", deleteErr), { status: 500 });
  }

  // auth.users relationships should cascade, but this keeps the local
  // profile row tidy if the auth API returns success before a cascade is visible.
  await admin.from("profiles").delete().eq("id", id);
  // NEON-595: best-effort cleanup of daily feature usage rows (no FK on that table).
  try {
    await admin.from("chat_feature_usage_daily").delete().eq("account_id", id);
  } catch {}

  if (email) {
    try {
      await admin.rpc("member_set_product", {
        p_email: email, p_product: "longboard-boardroom", p_add: false,
        p_actor: auth.user.id, p_actor_email: auth.user.email ?? null,
      });
    } catch {}
  }

  // #489/#557: drop this person's cached chat sign-in on this instance (others expire within 5 min).
  forgetChatUser(id);
  // #522: and they stop watching any live video now (best effort, after the response).
  removeStageMembersAfterResponse([stageMember]);
  return NextResponse.json({ id, deleted: true });
}
