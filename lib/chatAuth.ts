import { cookies, headers } from "next/headers";
import type { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { CHAT_SESSION_COOKIE } from "@/lib/chatLoginConfig";
import { chatSecretHash, validChatLoginSecret } from "@/lib/chatLoginProof";
import type { ChatEntitlements } from "@/lib/chatAccess";
import { shortscoutChatEntitlements, isPaidShortScoutLevel } from "@/lib/shortscoutPolicy";
import { chatSignInSessionKey, longboardSessionKey, readRequestContext } from "@/lib/chatRequestContext";
import type { ChatServerTiming } from "@/lib/chatServerTiming";
import { bearerChatApiToken, chatApiRouteAllowed } from "@/lib/chatApiToken";
import { shortScoutFromCopy } from "@/lib/chatRequestContext";
import { sessionRole } from "@/lib/chatRole";
import { ENTITLEMENTS, memberKeys } from "@/lib/memberAccess";
import { allowedChatRooms } from "@/lib/chatAccess";
import { chatAgentRouteAllowed, parseAgentIdentity, type ChatAgentIdentity } from "@/lib/chatAgents";

/** #444: the linked ShortScout account behind a bridged membership, left out otherwise. */
const bridgedSource = (renewal: { bridged: boolean; identity: { source_account_id?: string } | null }) =>
  renewal.bridged && typeof renewal.identity?.source_account_id === "string"
    ? { shortScoutSourceAccountId: renewal.identity.source_account_id }
    : {};
/** #384: the access field for entitlement keys, left out when there are none. */
const withMember = (keys: unknown) => {
  const member = memberKeys(keys);
  return member.length ? { member } : {};
};

export type BuildChatEntitlementsInput = {
  longboard: boolean;
  boardroom: boolean;
  role?: string | null;
  shortscoutLevel?: string | null;
  member?: unknown;
  botRooms?: readonly unknown[] | null;
};

/**
 * #574: pure extraction of how a signed-in account's ChatEntitlements is assembled from its
 * database state, shared by requireChatUser and Member Management so room previews always match
 * real chat access.
 */
export function buildChatEntitlements(input: BuildChatEntitlementsInput): ChatEntitlements {
  if (Array.isArray(input.botRooms)) {
    return {
      boardroom: false,
      longboard: false,
      shortscout: false,
      shortscoutMember: false,
      admin: false,
      botRooms: input.botRooms.filter((room): room is string => typeof room === "string"),
    };
  }
  const longboard = input.longboard === true;
  const admin = longboard && input.role === "admin";
  const member = withMember(input.member);
  const ss = shortscoutChatEntitlements(input.shortscoutLevel ?? undefined);
  const ssByHand = member.member?.includes(ENTITLEMENTS.ssMastermind) === true;
  return {
    boardroom: longboard && input.boardroom === true,
    longboard,
    shortscout: ss.shortscout || ssByHand,
    shortscoutMember: ss.shortscoutMember || ssByHand,
    admin,
    ...member,
  };
}
export type ChatAuthResult =
  | {
      ok: true;
      user: { id: string; email: string; role: "user" | "admin" };
      access: ChatEntitlements;
      serverSession: boolean;
      /**
       * #580: the ShortScout level the chat verified for this account (null when it has none). Never set
       * by SS Mastermind given by hand, so "connect ShortScout" and the sign-in recovery links keep
       * following the real membership while access.shortscout follows either.
       */
      shortScoutLevel?: string | null;
      hasSeparateShortScoutProfile?: boolean;
      /** #444: the linked ShortScout account (when bridged), to tell whether it still has its own profile. */
      shortScoutSourceAccountId?: string;
      /** CHAT-API: the request carried a personal API token instead of a browser sign-in. */
      apiToken?: boolean;
      /**
       * #450: the request carried an agent's token. user is the agent's owner (role "user", never
       * admin) and access.botRooms holds only the rooms the agent may read.
       */
      agent?: ChatAgentIdentity;
      /**
       * #489: a SHA-256 hash naming this sign-in, for caching per-session answers (the member row
       * in POST /api/chat/updates). Absent for API and agent tokens. Never the token itself.
       */
      sessionKey?: string;
    }
  | { ok: false; status: 401 | 403 | 503; error: string };

/**
 * #580: whether this viewer can connect a ShortScout account to their Rob Booker account. The rule
 * is the one the chat always had (a Rob Booker sign-in without a verified mastermind membership),
 * read from the verified level instead of access.shortscout, so a member with SS Mastermind given by
 * hand can still connect.
 */
export function canLinkShortScout(
  auth: Pick<Extract<ChatAuthResult, { ok: true }>, "serverSession" | "access" | "shortScoutLevel">,
): boolean {
  return !auth.serverSession && auth.access.longboard && auth.shortScoutLevel !== "mastermind";
}

/**
 * #580: whether this account has a ShortScout sign-in of its own (a verified paid level, or a
 * separate ShortScout profile). The sidebar uses it to send a lapsed member to ShortScout instead
 * of the contact page. Unchanged rule; it no longer reads access.shortscoutMember, which SS
 * Mastermind given by hand also sets.
 */
export function hasShortScoutSignIn(
  auth: Pick<Extract<ChatAuthResult, { ok: true }>, "shortScoutLevel" | "hasSeparateShortScoutProfile">,
): boolean {
  return isPaidShortScoutLevel(auth.shortScoutLevel) || !!auth.hasSeparateShortScoutProfile;
}

/**
 * The Longboard sign-in, verified locally against the project's signing keys (no Auth server
 * round trip). Its session is checked in the database by the request context, so signing out
 * still ends chat access straight away.
 */
async function longboardSignIn() {
  try {
    const { data } = await (await createClient()).auth.getClaims();
    const claims = data?.claims;
    return typeof claims?.sub === "string" && typeof claims.session_id === "string"
      ? { user: claims.sub, session: claims.session_id }
      : null;
  } catch {
    return null;
  }
}

/**
 * Chat identity does not confer access to any Longboard product API.
 * `fresh` (#522, the live video token): who is asking is read from the database for this request,
 * never taken from the 5-minute sign-in memory (lib/chatSessionCache.ts).
 */
export async function requireChatUser(
  _req?: NextRequest,
  timing?: ChatServerTiming,
  options?: { fresh?: boolean },
): Promise<ChatAuthResult> {
  const fresh = options?.fresh === true;
  const step = <T>(name: string, run: () => PromiseLike<T>): PromiseLike<T> =>
    timing ? timing.time(name, run) : run();
  // CHAT-API: a Bearer token never falls back to the browser's sign-in.
  const apiToken = bearerChatApiToken((await headers()).get("authorization"));
  if (apiToken !== undefined) return apiTokenUser(apiToken, _req, step);
  const lb = await step("auth_user", () => longboardSignIn());
  const admin = createChatAdminClient();
  if (!admin) return { ok: false, status: 503, error: "chat_unavailable" };
  if (lb) {
    // Profile, chat account (created on a first visit), Boardroom tag and ShortScout copy in one call.
    const context = await step("auth_context", () =>
      readRequestContext.longboard(admin, lb.user, lb.session, fresh),
    );
    if (context.mode === "unavailable") return { ok: false, status: 503, error: "chat_unavailable" };
    if (context.mode === "ok") {
      const renewal = context.shortscout;
      if (renewal.invalid) return { ok: false, status: 401, error: "unauthenticated" };
      // An overdue copy denies SS only; independently verified Longboard access remains.
      return {
        ok: true,
        user: context.user,
        access: buildChatEntitlements({
          longboard: true,
          boardroom: context.boardroom,
          role: context.user.role,
          shortscoutLevel: renewal.identity?.membership_level,
          member: context.member,
        }),
        serverSession: false,
        shortScoutLevel: renewal.identity?.membership_level ?? null,
        hasSeparateShortScoutProfile: renewal.bridged,
        ...bridgedSource(renewal),
        sessionKey: longboardSessionKey(lb.user, lb.session),
      };
    }
    // A signed-out session or a missing profile falls through to a chat sign-in, as before.
  }
  const token = (await cookies()).get(CHAT_SESSION_COOKIE)?.value;
  if (!validChatLoginSecret(token)) return { ok: false, status: 401, error: "unauthenticated" };
  const tokenHash = chatSecretHash(token);
  const context = await step("auth_session", () => readRequestContext.session(admin, tokenHash, fresh));
  if (context.mode === "unavailable") return { ok: false, status: 503, error: "chat_unavailable" };
  if (context.mode !== "ok") return { ok: false, status: 401, error: "unauthenticated" };
  const renewal = context.shortscout;
  const member = withMember(context.member);
  // #384: a club sign-in (member_open_chat_session) has no ShortScout identity at all: its
  // purchases are its access. It gets only what they unlock: no Longboard, ShortScout or admin.
  const clubOnly = !renewal.invalid && !renewal.unavailable && !renewal.bridged && !renewal.identity;
  if (clubOnly && "member" in member && !context.longboard)
    return {
      ok: true,
      user: { id: context.account, email: "", role: "user" },
      access: buildChatEntitlements({
        longboard: false,
        boardroom: false,
        role: null,
        shortscoutLevel: null,
        member: context.member,
      }),
      serverSession: true,
      shortScoutLevel: null,
      sessionKey: chatSignInSessionKey(tokenHash),
    };
  if (renewal.unavailable) return { ok: false, status: 503, error: "chat_unavailable" };
  const identity = renewal.identity;
  if (renewal.invalid || !identity || !isPaidShortScoutLevel(identity.membership_level))
    return { ok: false, status: 401, error: "unauthenticated" };
  const role = sessionRole(context);
  return {
    ok: true,
    user: { id: context.account, email: "", role },
    access: buildChatEntitlements({
      longboard: context.longboard,
      boardroom: context.boardroom,
      role,
      shortscoutLevel: identity.membership_level,
      member: context.member,
    }),
    serverSession: true,
    shortScoutLevel: identity.membership_level,
    hasSeparateShortScoutProfile: renewal.bridged,
    ...bridgedSource(renewal),
    sessionKey: chatSignInSessionKey(tokenHash),
  };
}

async function apiTokenUser(
  token: string | null,
  req: NextRequest | undefined,
  step: <T>(name: string, run: () => PromiseLike<T>) => PromiseLike<T>,
): Promise<ChatAuthResult> {
  if (!token) return { ok: false, status: 401, error: "invalid_token" };
  if (!chatApiRouteAllowed(req?.nextUrl?.pathname))
    return { ok: false, status: 403, error: "not_available_with_api_token" };
  const admin = createChatAdminClient();
  if (!admin) return { ok: false, status: 503, error: "chat_unavailable" };
  const { data, error } = await step("auth_api_token", () =>
    admin
      .rpc("chat_api_request_context", { p_token_hash: chatSecretHash(token) })
      .abortSignal(AbortSignal.timeout(5000)),
  );
  if (error || !data) return { ok: false, status: 503, error: "chat_unavailable" };
  // #450: not a personal token: maybe an agent's (a second call only for those, and bad tokens).
  if (data.mode === "unauthenticated") return agentTokenUser(admin, token, req, step);
  if (data.mode !== "ok") return { ok: false, status: 401, error: "invalid_token" };
  // #330: a bot account has only its listed rooms: never admin, Boardroom or ShortScout.
  if (Array.isArray(data.botRooms))
    return {
      ok: true,
      user: { id: data.user.id, email: data.user.email, role: "user" },
      access: buildChatEntitlements({
        longboard: false,
        boardroom: false,
        botRooms: data.botRooms,
      }),
      serverSession: false,
      shortScoutLevel: null,
      apiToken: true,
    };
  const renewal = shortScoutFromCopy(data.shortscout);
  if (renewal.invalid) return { ok: false, status: 401, error: "invalid_token" };
  const role = data.user.role === "admin" ? "admin" : "user";
  return {
    ok: true,
    user: { id: data.user.id, email: data.user.email, role },
    access: buildChatEntitlements({
      longboard: true,
      boardroom: data.boardroom === true,
      role,
      shortscoutLevel: renewal.identity?.membership_level,
      member: data.member,
    }),
    serverSession: false,
    shortScoutLevel: renewal.identity?.membership_level ?? null,
    hasSeparateShortScoutProfile: renewal.bridged,
    apiToken: true,
  };
}

/**
 * #450: an agent token. It speaks for the agent's owner as a plain member (never admin), only in
 * the rooms the agent may read (owner's rooms, the ceiling and the agent's own settings), and only
 * on the agent routes. A paused agent is refused at once.
 */
async function agentTokenUser(
  admin: NonNullable<ReturnType<typeof createChatAdminClient>>,
  token: string,
  req: NextRequest | undefined,
  step: <T>(name: string, run: () => PromiseLike<T>) => PromiseLike<T>,
): Promise<ChatAuthResult> {
  const { data, error } = await step("auth_agent_token", () =>
    admin
      .rpc("chat_agent_request_context", { p_token_hash: chatSecretHash(token) })
      .abortSignal(AbortSignal.timeout(5000)),
  );
  // Before the agents migration there is no such function: the token is just unknown.
  if (error?.code === "PGRST202" || error?.code === "42883")
    return { ok: false, status: 401, error: "invalid_token" };
  if (error || !data) return { ok: false, status: 503, error: "chat_unavailable" };
  if (data.mode === "agent_paused") return { ok: false, status: 403, error: "agent_paused" };
  const agent = data.mode === "ok" ? parseAgentIdentity(data.agent) : null;
  if (!agent) return { ok: false, status: 401, error: "invalid_token" };
  if (!chatAgentRouteAllowed(req?.nextUrl?.pathname))
    return { ok: false, status: 403, error: "not_available_with_agent_token" };
  const renewal = shortScoutFromCopy(data.shortscout);
  if (renewal.invalid) return { ok: false, status: 401, error: "invalid_token" };
  const owner = buildChatEntitlements({
    longboard: true,
    boardroom: data.boardroom === true,
    role: "user",
    shortscoutLevel: renewal.identity?.membership_level,
    member: data.member,
  });
  return {
    ok: true,
    user: { id: data.user.id, email: data.user.email, role: "user" },
    access: {
      ...owner,
      botRooms: allowedChatRooms(owner).filter((room) => agent.readRooms.includes(room)),
    },
    serverSession: false,
    shortScoutLevel: renewal.identity?.membership_level ?? null,
    apiToken: true,
    agent,
  };
}
