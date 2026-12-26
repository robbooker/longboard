import { NextRequest, NextResponse } from "next/server";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { requireAdmin } from "@/lib/auth";
import { plainErrorOnly } from "@/lib/plainError";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function adminSupabase() {
  return createSupabaseClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { id } = await params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  try {
    const admin = adminSupabase();
    const { data, error } = await admin
      .from("morning_email_archive")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) return NextResponse.json(plainErrorOnly("admin/morning-email/archive", "load_failed", error), { status: 500 });
    if (!data) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json(data);
  } catch (e) {
    return NextResponse.json(plainErrorOnly("admin/morning-email/archive", "load_failed", e), { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { id } = await params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  try {
    const admin = adminSupabase();
    const { data, error } = await admin
      .from("morning_email_archive")
      .delete()
      .eq("id", id)
      .select("id");
    if (error) return NextResponse.json(plainErrorOnly("admin/morning-email/archive", "delete_failed", error), { status: 500 });
    if (!data || data.length === 0) {
      return new Response(null, { status: 404 });
    }
    return new Response(null, { status: 204 });
  } catch (e) {
    return NextResponse.json(plainErrorOnly("admin/morning-email/archive", "delete_failed", e), { status: 500 });
  }
}
