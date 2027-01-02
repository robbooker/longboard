import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { hashInviteToken, inviteCutoff, inviteRecipient } from "@/lib/invites";
import { plainErrorBody } from "@/lib/plainError";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ClaimBody = {
  token?: unknown;
  password?: unknown;
};

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * A failed account write. The one reason meant for the person choosing a password (the sign-in
 * service turned the password down as too weak) is passed on in its own words, as before; every
 * other reason goes to the server log and the caller gets the plain sentence.
 */
function accountErrorBody(code: string, cause: unknown): { error: string; message: string } {
  const body = plainErrorBody("invites/claim", code, cause);
  const weak = !!cause && typeof cause === "object" && (cause as { code?: unknown }).code === "weak_password";
  const reason = weak ? (cause as { message?: unknown }).message : null;
  return typeof reason === "string" && reason ? { error: code, message: reason } : body;
}

export async function POST(req: NextRequest) {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return NextResponse.json({ error: "server_misconfigured" }, { status: 500 });
  }

  let body: ClaimBody;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const token = typeof body.token === "string" ? body.token.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (!token || token.length > 256) {
    return NextResponse.json({ error: "invalid_invite" }, { status: 400 });
  }
  if (password.length < 8) {
    return NextResponse.json({ error: "password_too_short" }, { status: 400 });
  }
  // The sign-in service refuses a password over 72 bytes; say so plainly instead of failing later.
  if (Buffer.byteLength(password, "utf8") > 72) {
    return NextResponse.json({ error: "password_too_long" }, { status: 400 });
  }

  const admin = adminClient();
  const tokenHash = hashInviteToken(token);

  // Read the link first and check its age here, then take it in one conditional write. The write
  // names the same link (its hash changes on every reset), so two requests cannot both take it.
  const { data: found, error: findErr } = await admin
    .from("invites")
    .select("id, invite_token_created_at, created_at")
    .eq("invite_token_hash", tokenHash)
    .is("accepted_at", null)
    .is("revoked_at", null)
    .maybeSingle();
  if (findErr) {
    return NextResponse.json(plainErrorBody("invites/claim", "invite_lookup_failed", findErr), { status: 500 });
  }
  const issued = found ? Date.parse(String(found.invite_token_created_at ?? found.created_at)) : NaN;
  const current = found?.invite_token_created_at == null ? issued >= inviteCutoff() : issued > inviteCutoff();
  if (!found || !current) {
    return NextResponse.json({ error: "invite_not_available" }, { status: 404 });
  }
  const acceptedAt = new Date().toISOString();
  const { data: invite, error: inviteErr } = await admin
    .from("invites")
    .update({ accepted_at: acceptedAt, invite_token_hash: null })
    .eq("id", found.id)
    .eq("invite_token_hash", tokenHash)
    .is("accepted_at", null)
    .is("revoked_at", null)
    .select("id, email")
    .maybeSingle();

  if (inviteErr) {
    return NextResponse.json(plainErrorBody("invites/claim", "invite_lookup_failed", inviteErr), { status: 500 });
  }
  if (!invite) {
    return NextResponse.json({ error: "invite_not_available" }, { status: 404 });
  }

  const email = String(invite.email).trim().toLowerCase();
  let completed = false;
  let failure = "profile_lookup_failed";
  try {
    const recipient = await inviteRecipient(admin, email);
    if (recipient.error) {
      return NextResponse.json(plainErrorBody("invites/claim", failure, recipient.error), { status: 500 });
    }
    if (recipient.privileged) {
      return NextResponse.json({ error: "invite_not_available" }, { status: 404 });
    }

    let userId = recipient.userId;
    failure = userId ? "user_update_failed" : "user_create_failed";
    const attributes = { password, email_confirm: true };
    if (userId) {
      const { error } = await admin.auth.admin.updateUserById(userId, attributes);
      if (error) return NextResponse.json(accountErrorBody(failure, error), { status: 500 });
    } else {
      const { data, error } = await admin.auth.admin.createUser({ email, ...attributes });
      if (error || !data?.user?.id) {
        return NextResponse.json(accountErrorBody(failure, error ?? "No user returned"), { status: 500 });
      }
      userId = data.user.id;
    }
    completed = true;
    return NextResponse.json({ email, userId });
  } catch (error) {
    return NextResponse.json(accountErrorBody(failure, error), { status: 500 });
  } finally {
    if (!completed) {
      const { error } = await admin
        .from("invites")
        .update({ accepted_at: null, invite_token_hash: tokenHash })
        .eq("id", invite.id)
        .eq("accepted_at", acceptedAt)
        .is("invite_token_hash", null)
        .is("revoked_at", null);
      if (error) plainErrorBody("invites/claim", "invite_restore_failed", error);
    }
  }
}
