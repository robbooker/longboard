import { createHash, randomBytes } from "node:crypto";

const INVITE_LIFETIME_DAYS = 30;

export function inviteCutoff() {
  return Date.now() - INVITE_LIFETIME_DAYS * 24 * 60 * 60 * 1000;
}

export type InviteLink = {
  token: string;
  tokenHash: string;
  url: string;
};

export function inviteBaseUrl() {
  return process.env.NEXT_PUBLIC_SITE_URL ?? "https://longboardai.com";
}

export function hashInviteToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function createInviteLink(): InviteLink {
  const token = randomBytes(32).toString("base64url");
  return {
    token,
    tokenHash: hashInviteToken(token),
    url: `${inviteBaseUrl()}/invite/${token}`,
  };
}

export function inviteUrlForToken(token: string) {
  return `${inviteBaseUrl()}/invite/${token}`;
}

export async function inviteRecipient(admin: import("@supabase/supabase-js").SupabaseClient, email: string) {
  const address = email.trim().toLowerCase();
  const { data, error } = await admin
    .from("profiles")
    .select("id, email, role")
    .ilike("email", address.replace(/[\\%_]/g, "\\$&"))
    .order("created_at", { ascending: false });

  const matches = data?.filter((row) => row.email.toLowerCase() === address);
  return {
    error,
    privileged: matches?.some((row) => row.role === "admin" || row.role === "owner"),
    userId: matches?.[0]?.id as string | undefined,
  };
}
