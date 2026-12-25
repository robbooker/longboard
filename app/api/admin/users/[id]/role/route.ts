import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/auth";
import { isOwnerProtectedFrom, OWNER_PROTECTED_MESSAGE } from "@/lib/chatOwner";
import { forgetChatUser } from "@/lib/chatSessionCache";
import { removeStageViewerAfterResponse } from "@/lib/chatStageRemove";
import { plainErrorBody } from "@/lib/plainError";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { id } = await params;

  let body: { role?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const nextRole = body.role;
  if (nextRole !== "user" && nextRole !== "admin") {
    return NextResponse.json({ error: "invalid_role" }, { status: 400 });
  }

  if (id === auth.user.id && nextRole === "user") {
    return NextResponse.json({ error: "cannot_demote_self" }, { status: 400 });
  }

  if (isOwnerProtectedFrom(id, auth.user.id)) {
    return NextResponse.json({ error: "owner_protected", message: OWNER_PROTECTED_MESSAGE }, { status: 403 });
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    return NextResponse.json({ error: "server_misconfigured" }, { status: 500 });
  }

  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data, error } = await admin
    .from("profiles")
    .update({ role: nextRole, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select("id, email, role, created_at")
    .single();

  if (error) {
    return NextResponse.json(plainErrorBody("admin/users/[id]/role", "update_failed", error), { status: 500 });
  }
  if (!data) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  // #489: the cached chat sign-in carries the role (admin), so drop it on this instance.
  forgetChatUser(id);
  // #522: an admin made a member again leaves any live video; their player asks for a new token,
  // which is given only for rooms they may still watch (best effort, after the response).
  if (nextRole === "user") removeStageViewerAfterResponse(id);
  return NextResponse.json(data);
}
