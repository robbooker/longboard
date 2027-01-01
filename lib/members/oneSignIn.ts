import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { SupabaseClient } from "@supabase/supabase-js";
import { chatSecretHash, newChatLoginSecret, validChatLoginSecret } from "@/lib/chatLoginProof";
import { verifyCurrentShortScoutAuthorization } from "@/lib/chatShortScoutAuthorization";
import { forgetChatUser } from "@/lib/chatSessionCache";
import { JOIN_DOORS, JOIN_DOOR_KEYS, doorLandingPath, type JoinDoorKey } from "./doors";
import { profileStatus, redeemJoinCode } from "./join";

const closedKeys = JOIN_DOOR_KEYS.flatMap((key) =>
  JOIN_DOORS[key].open ? [] : JOIN_DOORS[key].entitlements,
);
type Offer =
  | { kind: "longboard"; account: string; id: string }
  | { kind: "member"; account: string | null; person: string; entitlement: string; door: JoinDoorKey }
  | { kind: "shortscout"; account: string; source: string; subject: string };

export async function directoryPerson(db: SupabaseClient, email: string) {
  const { data, error } = await db.from("member_people").select("id").eq("email", email).maybeSingle();
  if (error) throw Error("directory_unavailable");
  return data?.id as string | undefined;
}

async function liveAccess(db: SupabaseClient, offer: Extract<Offer, { kind: "shortscout" }>) {
  const args = { p_subject: offer.subject, p_run: randomUUID() };
  const start = await db.rpc("begin_chat_shortscout_sync", args);
  if (start.error || start.data?.mode !== "refresh" || !Number.isSafeInteger(start.data.generation))
    return "unavailable";
  const proof = await verifyCurrentShortScoutAuthorization(offer.subject);
  const applied = await db.rpc("finish_chat_shortscout_sync", {
    ...args,
    p_generation: start.data.generation,
    p_state: proof.state,
    p_level: proof.level,
  });
  if (applied.error || applied.data !== true) return "unavailable";
  forgetChatUser(offer.source);
  forgetChatUser(offer.account);
  return proof.state;
}

async function signInOptions(db: SupabaseClient, email: string, selected?: Offer) {
  const offers: Offer[] = [];
  const person = await directoryPerson(db, email);
  if (!person) return { password: false, offers };
  const profile = await profileStatus(db, email, true);
  if (profile.status === "longboard_account") return { password: true, offers };
  if (profile.status === "account") {
    offers.push({ kind: "longboard", account: profile.account ?? profile.id, id: profile.id });
  } else {
    const { data, error } = await db.rpc("member_closed_session", { p_email: email, p_keys: closedKeys });
    if (error || !data) throw Error("lookup_failed");
    const door = JOIN_DOOR_KEYS.find(
      (key) => !JOIN_DOORS[key].open && JOIN_DOORS[key].entitlements.includes(data.entitlement),
    );
    if (data.person === person && door)
      offers.push({ kind: "member", account: data.account, person, entitlement: data.entitlement, door });
  }
  if (!selected || selected.kind === "shortscout") {
    const { data, error } = await db.rpc("member_open_provider_session", { p_email: email });
    if (error || !data) throw Error("lookup_failed");
    if (data.account && !offers.some((o) => o.account === data.account)) {
      const offer = {
        kind: "shortscout",
        account: data.account,
        source: data.source,
        subject: data.subject,
      } as const;
      if (!selected || isDeepStrictEqual(selected, offer)) {
        const access = await liveAccess(db, offer);
        if (access === "allow") offers.push(offer);
        // An outage is not a refusal: say so, unless the person has another profile to open.
        else if (access === "unavailable" && !offers.length) throw Error("shortscout_unavailable");
      }
    }
  }
  return { password: false, offers };
}

export async function verifyOneSignIn(
  db: SupabaseClient,
  email: string,
  payload: { code?: unknown; token?: unknown; choice?: unknown },
) {
  const refused = { error: "code_refused", status: 400 } as const;
  let selected: Offer | undefined;
  let codeId = "";
  if (payload.token !== undefined || payload.choice !== undefined) {
    if (!validChatLoginSecret(payload.token) || payload.code !== undefined) return refused;
    const { data, error } = await db
      .from("member_login_codes")
      .update({ choice_hash: null })
      .eq("email", email)
      .eq("choice_hash", chatSecretHash(payload.token))
      .gt("expires_at", new Date().toISOString())
      .select("choice_offers")
      .maybeSingle();
    if (error) throw Error("choice_unavailable");
    selected = data?.choice_offers?.find((item: Offer) => item.kind === payload.choice);
    if (!selected) return refused;
  } else {
    const checked = await redeemJoinCode(db, email, payload.code, new Date(), (id) => {
      codeId = id;
    });
    if (checked === "unavailable") throw Error(checked);
    if (checked !== "ok") return refused;
  }
  const { password, offers } = await signInOptions(db, email, selected);
  if (password) return { error: "password_required", status: 403 } as const;
  if (!selected && offers.length > 1) {
    const token = newChatLoginSecret();
    const { data, error } = await db
      .from("member_login_codes")
      .update({ choice_hash: chatSecretHash(token), choice_offers: offers })
      .eq("id", codeId)
      .select("id")
      .single();
    if (error || !data) throw Error("choice_unavailable");
    return { choices: offers.map((o) => o.kind), token };
  }
  const offer = selected ? offers.find((o) => isDeepStrictEqual(o, selected)) : offers[0];
  const denied = { error: "no_access", status: 403 } as const;
  if (!offer) return denied;
  if (offer.kind === "longboard") return offer;
  const session = newChatLoginSecret();
  const args = { p_email: email, p_session_hash: chatSecretHash(session) };
  const { data, error } =
    offer.kind === "member"
      ? await db.rpc("member_closed_session", {
          ...args,
          p_keys: closedKeys,
          p_expected: { account: offer.account, person: offer.person, entitlement: offer.entitlement },
        })
      : await db.rpc("member_open_provider_session", {
          ...args,
          p_expected: { account: offer.account, source: offer.source, subject: offer.subject },
        });
  if (error || !data) throw Error("session_unavailable");
  if (data.status !== "ok") return denied;
  return {
    kind: offer.kind,
    session,
    needsName: data.member !== true,
    next: offer.kind === "member" ? doorLandingPath(offer.door) : "/chat?room=social",
  };
}
