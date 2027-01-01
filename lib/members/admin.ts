import type { SupabaseClient } from "@supabase/supabase-js";
import { buildChatEntitlements } from "@/lib/chatAuth";
import { shortScoutFromCopy } from "@/lib/chatRequestContext";
import { memberKeys, normalizeEmail } from "@/lib/memberAccess";
import { isPaidShortScoutLevel } from "@/lib/shortscoutPolicy";
import type { MemberEntitlement, MemberPerson, MemberPurchase } from "@/lib/members/types";
import { disputeLabel } from "@/lib/members/disputes";
import {
  BOARDROOM_COHORT_TAGS,
  KNOWN_ACCESS_KEYS,
  KNOWN_MEMBER_TAGS,
  accessLabel,
  accessSourceLabel,
  accessStateLabel,
  historyActionLabel,
  productLabel,
  roomsBySidebarGroup,
  shortScoutSignInLevelLabel,
  shortScoutStatusLabel,
  signInMethodLabel,
  type MemberLogAction,
  type MemberRoomGroup,
  type ShortScoutDisplayStatus,
  type SignInMethod,
} from "@/lib/members/labels";

export const SEARCH_RESULT_LIMIT = 25;
export const SEARCH_POOL_LIMIT = 200;
/** A one-letter search matches nearly everyone, so it waits for a second letter. */
export const SEARCH_MIN_CHARS = 2;
/** Long id lists are asked for in pieces: each one travels in a request address, which has a size limit. */
const IN_CHUNK = 60;

export type InRead = { data: unknown[] | null; error: unknown };

/** `select cols from table where column in (values)`, in pieces of IN_CHUNK, as one answer. */
export async function selectIn(
  db: SupabaseClient,
  table: string,
  cols: string,
  column: string,
  values: readonly string[],
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  narrow: (query: any) => any = (query) => query,
): Promise<InRead> {
  const unique = [...new Set(values)];
  if (!unique.length) return { data: [], error: null };
  const pieces: string[][] = [];
  for (let i = 0; i < unique.length; i += IN_CHUNK) pieces.push(unique.slice(i, i + IN_CHUNK));
  const answers = (await Promise.all(
    pieces.map((piece) => narrow(db.from(table).select(cols)).in(column, piece)),
  )) as InRead[];
  const failed = answers.find((answer) => answer.error);
  if (failed) return { data: null, error: failed.error };
  return { data: answers.flatMap((answer) => answer.data ?? []), error: null };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MEMBER_KEY_RE = /^(lb|mp|ca):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export type MemberKeyParts = { kind: "lb" | "mp" | "ca"; id: string };

export function parseMemberKey(value: unknown): MemberKeyParts | null {
  if (typeof value !== "string") return null;
  const match = MEMBER_KEY_RE.exec(value.trim());
  if (!match) return null;
  return { kind: match[1].toLowerCase() as "lb" | "mp" | "ca", id: match[2].toLowerCase() };
}

export function entitlementActive(
  row: Pick<MemberEntitlement, "revoked_at" | "starts_at" | "ends_at">,
  now = Date.now(),
) {
  return !row.revoked_at && Date.parse(row.starts_at) <= now && (!row.ends_at || Date.parse(row.ends_at) > now);
}

/** Escape SQL LIKE wildcards so user-entered %, _, and \ are matched literally. */
export function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, (c) => `\\${c}`);
}

const likePattern = (q: string) => `%${escapeLike(q)}%`;

/**
 * Pure case-insensitive partial matcher against email, account name, and chat display name,
 * plus exact full-UUID matching against ShortScout user ID.
 * Score: 3 = exact match, 2 = starts-with match, 1 = substring match, 0 = no match.
 */
export function matchMemberSearch(
  candidate: {
    email?: string | null;
    name?: string | null;
    displayName?: string | null;
    shortScoutUserId?: string | null;
  },
  rawQuery: string,
): { matched: boolean; score: number } {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return { matched: false, score: 0 };
  const fields = [candidate.email, candidate.name, candidate.displayName]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.trim().toLowerCase());
  let best = 0;
  for (const field of fields) {
    if (field === q) {
      best = Math.max(best, 3);
    } else if (field.startsWith(q)) {
      best = Math.max(best, 2);
    } else if (field.includes(q)) {
      best = Math.max(best, 1);
    }
  }
  if (
    UUID_RE.test(q) &&
    typeof candidate.shortScoutUserId === "string" &&
    candidate.shortScoutUserId.trim().toLowerCase() === q
  ) {
    best = Math.max(best, 3);
  }
  return { matched: best > 0, score: best };
}

export type MemberSummary = {
  memberKey: string;
  name: string | null;
  email: string | null;
  displayName: string | null;
  signInMethods: { id: SignInMethod; label: string }[];
  hasChatProfile: boolean;
  isBot: boolean;
};

export type MemberSearchResult = {
  members: MemberSummary[];
  total: number;
  more: number;
  moreIsFloor: boolean;
};

export type MemberAccessRow = {
  id: string;
  key: string;
  label: string;
  source: MemberEntitlement["granted_by"];
  sourceLabel: string;
  grantedByLabel: string | null;
  grantedAt: string | null;
  endsAt: string | null;
  note: string | null;
  active: boolean;
  removed: boolean;
  stateLabel: string;
  canRemove: boolean;
};

export type MemberPurchaseRow = {
  id: string;
  productLabel: string;
  kind: MemberPurchase["kind"];
  status: string;
  amount: number | null;
  currency: string | null;
  livemode: boolean;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  canceled: boolean;
  refunded: boolean;
  refundedAmount: number;
  /** A chargeback on this purchase: open (access off), won (access back), lost (off for good), closed, or a bank inquiry (access kept). */
  dispute: { status: string; label: "open" | "won" | "lost" | "closed" | "inquiry"; disputedAt: string | null; evidenceDueBy: string | null } | null;
  createdAt: string;
};

export type MemberHistoryRow = {
  id: string;
  action: MemberLogAction;
  description: string;
  actorLabel: string;
  note: string | null;
  createdAt: string;
};

export type MemberDetail = {
  memberKey: string;
  longboardUserId: string | null;
  personId: string | null;
  chatAccountId: string | null;
  name: string | null;
  email: string | null;
  displayName: string | null;
  joinedAt: string | null;
  signInMethods: { id: SignInMethod; label: string }[];
  hasChatProfile: boolean;
  isBot: boolean;
  products: { key: string; label: string; tagged: boolean }[];
  productEmail: string | null;
  tags: string[];
  canEditTags: boolean;
  access: MemberAccessRow[];
  canGrantAccess: boolean;
  shortscout: {
    status: ShortScoutDisplayStatus;
    label: string;
    note: string;
    userId: string | null;
    signInOnly: boolean;
  };
  roomGroups: MemberRoomGroup[];
  purchases: MemberPurchaseRow[];
  welcome: {
    personId: string;
    status: MemberPerson["welcome_status"];
    kind: MemberPerson["welcome_kind"];
    sentAt: string | null;
  } | null;
  history: MemberHistoryRow[];
};

type ProfileRow = { id: string; email: string; role: string; created_at?: string | null };
type ChatAccountRow = { id: string; longboard_user_id: string | null; created_at?: string | null };
type ChatMemberRow = { id: string; user_id: string; display_name: string; created_at?: string | null; merged_into?: string | null };
type ShortScoutIdentityRow = { account_id: string; subject?: string | null; membership_level?: string | null };
type ShortScoutLinkRow = { lb_account_id: string; source_account_id?: string | null; subject?: string | null };
type BotRow = { account_id: string; allowed_rooms?: string[] | null };

function computeSignInMethods(opts: {
  hasLongboard: boolean;
  hasShortScout: boolean;
  hasMemberPerson: boolean;
}): { id: SignInMethod; label: string }[] {
  const methods: SignInMethod[] = [];
  if (opts.hasLongboard) methods.push("longboard");
  if (opts.hasShortScout) methods.push("shortscout");
  if (opts.hasMemberPerson && !opts.hasLongboard) methods.push("email_link");
  return methods.map((id) => ({ id, label: signInMethodLabel(id) }));
}

function earliestIso(values: (string | null | undefined)[]): string | null {
  let bestMs = Number.POSITIVE_INFINITY;
  let bestIso: string | null = null;
  for (const v of values) {
    if (!v) continue;
    const ms = Date.parse(v);
    if (Number.isFinite(ms) && ms < bestMs) {
      bestMs = ms;
      bestIso = v;
    }
  }
  return bestIso;
}

/**
 * Search across profiles (email), member_people (email, name), longboard_chat_members
 * (display_name), and (for full UUID queries) ShortScout user IDs in chat_provider_identities
 * and active chat_shortscout_membership_links. Merges multi-table matches into one summary per
 * person, excludes bot accounts, and caps results at 25. Never logs the query or any member PII.
 */
export async function searchMembers(
  db: SupabaseClient,
  rawQuery: string,
  limit = SEARCH_RESULT_LIMIT,
): Promise<MemberSearchResult> {
  const q = rawQuery.trim().slice(0, 120);
  if (q.length < SEARCH_MIN_CHARS) return { members: [], total: 0, more: 0, moreIsFloor: false };

  const pattern = likePattern(q);
  const exactUuid = UUID_RE.test(q) ? q.toLowerCase() : null;
  const [profRes, peopleByEmailRes, peopleByNameRes, chatMembersRes, ssBySubjectRes, ssLinkBySubjectRes] =
    await Promise.all([
      db.from("profiles").select("id, email, role").ilike("email", pattern).order("email", { ascending: true }).limit(SEARCH_POOL_LIMIT),
      db.from("member_people").select("id, email, name, chat_account_id, created_at, directory_created").ilike("email", pattern).order("email", { ascending: true }).limit(SEARCH_POOL_LIMIT),
      db.from("member_people").select("id, email, name, chat_account_id, created_at, directory_created").ilike("name", pattern).order("name", { ascending: true }).limit(SEARCH_POOL_LIMIT),
      db.from("longboard_chat_members").select("id, user_id, display_name, created_at").is("merged_into", null).ilike("display_name", pattern).order("display_name", { ascending: true }).limit(SEARCH_POOL_LIMIT),
      exactUuid
        ? db.from("chat_provider_identities").select("account_id, subject").eq("provider", "shortscout").eq("subject", exactUuid).limit(SEARCH_POOL_LIMIT)
        : Promise.resolve({ data: [], error: null }),
      exactUuid
        ? db.from("chat_shortscout_membership_links").select("lb_account_id, source_account_id, subject").eq("subject", exactUuid).is("revoked_at", null).limit(SEARCH_POOL_LIMIT)
        : Promise.resolve({ data: [], error: null }),
    ]);

  if (
    profRes.error ||
    peopleByEmailRes.error ||
    peopleByNameRes.error ||
    chatMembersRes.error ||
    ssBySubjectRes.error ||
    ssLinkBySubjectRes.error
  ) {
    throw new Error("members_unavailable");
  }

  const profilesMap = new Map<string, ProfileRow>();
  const peopleById = new Map<string, MemberPerson>();
  const chatMemberByAccount = new Map<string, ChatMemberRow>();
  const shortScoutSubjectByAccount = new Map<string, string>();
  const bridgedSourceAccounts = new Set<string>();
  const seedShortScoutAccountIds = new Set<string>();

  for (const row of (profRes.data ?? []) as ProfileRow[]) profilesMap.set(row.id, row);
  for (const row of (peopleByEmailRes.data ?? []) as MemberPerson[]) peopleById.set(row.id, row);
  for (const row of (peopleByNameRes.data ?? []) as MemberPerson[]) peopleById.set(row.id, row);
  for (const row of (chatMembersRes.data ?? []) as ChatMemberRow[]) chatMemberByAccount.set(row.user_id, row);
  for (const row of (ssBySubjectRes.data ?? []) as ShortScoutIdentityRow[]) {
    if (row.account_id) {
      seedShortScoutAccountIds.add(row.account_id);
      if (row.subject) shortScoutSubjectByAccount.set(row.account_id, row.subject);
    }
  }
  for (const row of (ssLinkBySubjectRes.data ?? []) as ShortScoutLinkRow[]) {
    if (row.lb_account_id) {
      seedShortScoutAccountIds.add(row.lb_account_id);
      if (row.subject) shortScoutSubjectByAccount.set(row.lb_account_id, row.subject);
    }
    if (row.source_account_id) bridgedSourceAccounts.add(row.source_account_id);
  }

  const moreIsFloor =
    (profRes.data?.length ?? 0) >= SEARCH_POOL_LIMIT ||
    (peopleByEmailRes.data?.length ?? 0) >= SEARCH_POOL_LIMIT ||
    (peopleByNameRes.data?.length ?? 0) >= SEARCH_POOL_LIMIT ||
    (chatMembersRes.data?.length ?? 0) >= SEARCH_POOL_LIMIT;

  if (
    profilesMap.size === 0 &&
    peopleById.size === 0 &&
    chatMemberByAccount.size === 0 &&
    seedShortScoutAccountIds.size === 0
  ) {
    return { members: [], total: 0, more: 0, moreIsFloor: false };
  }

  // Step 2: cross-link ONLY the matched records so one person across tables merges into one row.
  const seedChatAccountIds = new Set<string>([
    ...chatMemberByAccount.keys(),
    ...seedShortScoutAccountIds,
    ...[...peopleById.values()].map((p) => p.chat_account_id).filter((id): id is string => typeof id === "string"),
  ]);
  const seedProfileIds = new Set<string>(profilesMap.keys());
  const seedEmails = new Set<string>();
  for (const p of profilesMap.values()) {
    const e = normalizeEmail(p.email);
    if (e) seedEmails.add(e);
  }
  for (const p of peopleById.values()) {
    const e = normalizeEmail(p.email);
    if (e) seedEmails.add(e);
  }

  const chatAccountsById = new Map<string, ChatAccountRow>();
  const ACCOUNT_COLS = "id, longboard_user_id, created_at";
  const PERSON_COLS = "id, email, name, chat_account_id, created_at, directory_created";
  const [acctByIdRes, acctByLbRes, extraProfilesByEmailRes, extraPeopleByEmailRes, extraPeopleByAcctRes] = await Promise.all([
    selectIn(db, "chat_accounts", ACCOUNT_COLS, "id", [...seedChatAccountIds]),
    selectIn(db, "chat_accounts", ACCOUNT_COLS, "longboard_user_id", [...seedProfileIds]),
    selectIn(db, "profiles", "id, email, role", "email", [...seedEmails]),
    selectIn(db, "member_people", PERSON_COLS, "email", [...seedEmails]),
    selectIn(db, "member_people", PERSON_COLS, "chat_account_id", [...seedChatAccountIds]),
  ]);

  if (
    acctByIdRes.error ||
    acctByLbRes.error ||
    extraProfilesByEmailRes.error ||
    extraPeopleByEmailRes.error ||
    extraPeopleByAcctRes.error
  ) {
    throw new Error("members_unavailable");
  }

  for (const row of (acctByIdRes.data ?? []) as ChatAccountRow[]) chatAccountsById.set(row.id, row);
  for (const row of (acctByLbRes.data ?? []) as ChatAccountRow[]) chatAccountsById.set(row.id, row);
  for (const row of (extraProfilesByEmailRes.data ?? []) as ProfileRow[]) profilesMap.set(row.id, row);
  for (const row of (extraPeopleByEmailRes.data ?? []) as MemberPerson[]) peopleById.set(row.id, row);
  for (const row of (extraPeopleByAcctRes.data ?? []) as MemberPerson[]) peopleById.set(row.id, row);

  // Pull any profiles referenced by chat_accounts.longboard_user_id that weren't matched directly by email.
  const missingProfileIds = [...chatAccountsById.values()]
    .map((a) => a.longboard_user_id)
    .filter((id): id is string => typeof id === "string" && !profilesMap.has(id));

  if (missingProfileIds.length) {
    const missingProfRes = await selectIn(db, "profiles", "id, email, role", "id", missingProfileIds);
    if (missingProfRes.error) throw new Error("members_unavailable");
    for (const row of (missingProfRes.data ?? []) as ProfileRow[]) {
      profilesMap.set(row.id, row);
      const e = normalizeEmail(row.email);
      if (e) seedEmails.add(e);
    }
    const missingEmails = [...profilesMap.values()]
      .filter((p) => missingProfileIds.includes(p.id))
      .map((p) => normalizeEmail(p.email))
      .filter((e): e is string => !!e);
    if (missingEmails.length) {
      const morePeopleRes = await selectIn(db, "member_people", PERSON_COLS, "email", missingEmails);
      if (!morePeopleRes.error) {
        for (const row of (morePeopleRes.data ?? []) as MemberPerson[]) peopleById.set(row.id, row);
      }
    }
  }

  // Gather all known chat account IDs across every linked person so we can fetch display names, SS flags, and bots.
  const allChatAccountIds = new Set<string>([...chatAccountsById.keys(), ...seedChatAccountIds]);
  for (const p of peopleById.values()) {
    if (p.chat_account_id) allChatAccountIds.add(p.chat_account_id);
  }
  for (const pid of profilesMap.keys()) {
    // Longboard chat_accounts usually have id = profile.id; include linked accounts too.
    allChatAccountIds.add(pid);
  }

  const allAccountList = [...allChatAccountIds];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const unmerged = (query: any) => query.is("merged_into", null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const shortscoutOnly = (query: any) => query.eq("provider", "shortscout");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const liveLink = (query: any) => query.is("revoked_at", null);
  const [moreChatMembersRes, ssDirectRes, ssLinkRes, botsRes] = await Promise.all([
    selectIn(db, "longboard_chat_members", "id, user_id, display_name, created_at", "user_id", allAccountList, unmerged),
    selectIn(db, "chat_provider_identities", "account_id, subject", "account_id", allAccountList, shortscoutOnly),
    selectIn(db, "chat_shortscout_membership_links", "lb_account_id, source_account_id, subject", "lb_account_id", allAccountList, liveLink),
    selectIn(db, "chat_bot_accounts", "account_id", "account_id", allAccountList),
  ]);

  if (moreChatMembersRes.error || ssDirectRes.error || ssLinkRes.error || botsRes.error) {
    throw new Error("members_unavailable");
  }

  for (const row of (moreChatMembersRes.data ?? []) as ChatMemberRow[]) {
    chatMemberByAccount.set(row.user_id, row);
  }
  const shortScoutAccounts = new Set<string>([...shortScoutSubjectByAccount.keys()]);
  for (const row of (ssDirectRes.data ?? []) as ShortScoutIdentityRow[]) {
    shortScoutAccounts.add(row.account_id);
    if (row.subject) shortScoutSubjectByAccount.set(row.account_id, row.subject);
  }
  for (const row of (ssLinkRes.data ?? []) as ShortScoutLinkRow[]) {
    shortScoutAccounts.add(row.lb_account_id);
    if (row.subject) shortScoutSubjectByAccount.set(row.lb_account_id, row.subject);
    if (row.source_account_id) bridgedSourceAccounts.add(row.source_account_id);
  }
  const botAccounts = new Set<string>(((botsRes.data ?? []) as BotRow[]).map((r) => r.account_id));

  // Build lookup indexes for merging.
  const chatAccountByLbId = new Map<string, ChatAccountRow>();
  for (const acct of chatAccountsById.values()) {
    if (acct.longboard_user_id) chatAccountByLbId.set(acct.longboard_user_id, acct);
  }
  const personByEmail = new Map<string, MemberPerson>();
  const personByChatAccount = new Map<string, MemberPerson>();
  for (const person of peopleById.values()) {
    const e = normalizeEmail(person.email);
    if (e) personByEmail.set(e, person);
    if (person.chat_account_id) personByChatAccount.set(person.chat_account_id, person);
  }

  const consumedPersonIds = new Set<string>();
  const consumedChatAccountIds = new Set<string>();
  const candidates: { summary: MemberSummary; score: number; sortKey: string }[] = [];

  const pushIfMatched = (summary: MemberSummary, shortScoutUserId?: string | null) => {
    if (summary.isBot) return;
    const check = matchMemberSearch(
      {
        email: summary.email,
        name: summary.name,
        displayName: summary.displayName,
        shortScoutUserId,
      },
      q,
    );
    if (!check.matched) return;
    const sortKey = (summary.name ?? summary.displayName ?? summary.email ?? summary.memberKey).toLowerCase();
    candidates.push({ summary, score: check.score, sortKey });
  };

  // 1. Longboard profiles (canonical key: lb:<profile.id>).
  for (const profile of profilesMap.values()) {
    const email = normalizeEmail(profile.email) ?? profile.email.trim().toLowerCase();
    const chatAcct = chatAccountByLbId.get(profile.id);
    const chatAccountId = chatAcct?.id ?? (chatMemberByAccount.has(profile.id) ? profile.id : null);
    const person =
      (chatAccountId ? personByChatAccount.get(chatAccountId) : undefined) ?? personByEmail.get(email) ?? null;
    if (person) consumedPersonIds.add(person.id);
    if (chatAccountId) consumedChatAccountIds.add(chatAccountId);
    if (person?.chat_account_id) consumedChatAccountIds.add(person.chat_account_id);
    const resolvedChatId = chatAccountId ?? person?.chat_account_id ?? null;
    const chatMember = resolvedChatId ? chatMemberByAccount.get(resolvedChatId) : undefined;

    pushIfMatched(
      {
        memberKey: `lb:${profile.id}`,
        name: person?.name ?? null,
        email,
        displayName: chatMember?.display_name ?? null,
        signInMethods: computeSignInMethods({
          hasLongboard: true,
          hasShortScout: Boolean(resolvedChatId && shortScoutAccounts.has(resolvedChatId)),
          hasMemberPerson: Boolean(person),
        }),
        hasChatProfile: Boolean(chatMember),
        isBot: Boolean(resolvedChatId && botAccounts.has(resolvedChatId)),
      },
      resolvedChatId ? shortScoutSubjectByAccount.get(resolvedChatId) ?? null : null,
    );
  }

  // 2. Non-Longboard member_people rows (buyers, manual grants, club/door sign-ups).
  for (const person of peopleById.values()) {
    if (consumedPersonIds.has(person.id)) continue;
    const chatAccountId = person.chat_account_id ?? null;
    if (chatAccountId) consumedChatAccountIds.add(chatAccountId);
    const chatMember = chatAccountId ? chatMemberByAccount.get(chatAccountId) : undefined;

    pushIfMatched(
      {
        memberKey: `mp:${person.id}`,
        name: person.name ?? null,
        email: normalizeEmail(person.email) ?? person.email,
        displayName: chatMember?.display_name ?? null,
        signInMethods: computeSignInMethods({
          hasLongboard: false,
          hasShortScout: Boolean(chatAccountId && shortScoutAccounts.has(chatAccountId)),
          hasMemberPerson: !person.directory_created || !!person.chat_account_id,
        }),
        hasChatProfile: Boolean(chatMember),
        isBot: Boolean(chatAccountId && botAccounts.has(chatAccountId)),
      },
      chatAccountId ? shortScoutSubjectByAccount.get(chatAccountId) ?? null : null,
    );
  }

  // 3. Standalone chat accounts (e.g. ShortScout-only members matched by chat name or ShortScout user ID).
  const standaloneAccountIds = new Set<string>([
    ...chatMemberByAccount.keys(),
    ...seedShortScoutAccountIds,
  ]);
  for (const accountId of standaloneAccountIds) {
    if (consumedChatAccountIds.has(accountId)) continue;
    if (bridgedSourceAccounts.has(accountId)) continue;
    const acct = chatAccountsById.get(accountId);
    if (acct?.longboard_user_id && profilesMap.has(acct.longboard_user_id)) continue;
    const chatMember = chatMemberByAccount.get(accountId);
    pushIfMatched(
      {
        memberKey: `ca:${accountId}`,
        name: null,
        email: null,
        displayName: chatMember?.display_name ?? null,
        signInMethods: computeSignInMethods({
          hasLongboard: false,
          hasShortScout: shortScoutAccounts.has(accountId),
          hasMemberPerson: false,
        }),
        hasChatProfile: Boolean(chatMember),
        isBot: botAccounts.has(accountId),
      },
      shortScoutSubjectByAccount.get(accountId) ?? null,
    );
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.sortKey.localeCompare(b.sortKey);
  });

  const members = candidates.slice(0, limit).map((c) => c.summary);
  const total = candidates.length;
  return {
    members,
    total,
    more: Math.max(0, total - limit),
    moreIsFloor,
  };
}

/** Safely read a profiles row even if an older minimal test fixture omits profiles.created_at. */
async function readProfileRow(db: SupabaseClient, filter: { id?: string; email?: string }): Promise<ProfileRow | null> {
  const build = (cols: string) => {
    const q = db.from("profiles").select(cols);
    return filter.id ? q.eq("id", filter.id).maybeSingle() : q.eq("email", filter.email!).maybeSingle();
  };
  const first = await build("id, email, role, created_at");
  if (!first.error) return (first.data as ProfileRow | null) ?? null;
  const fallback = await build("id, email, role");
  if (fallback.error) return null;
  return (fallback.data as ProfileRow | null) ?? null;
}

/**
 * Resolve full details for one member card using the exact same ChatEntitlements builder
 * and allowedChatRooms / sidebarGroupsFor rules that Rob Booker Chat uses.
 */
export async function getMemberDetail(db: SupabaseClient, rawMemberKey: string): Promise<MemberDetail | null> {
  const parsed = parseMemberKey(rawMemberKey);
  if (!parsed) return null;

  let profile: ProfileRow | null = null;
  let person: MemberPerson | null = null;
  let chatAccount: ChatAccountRow | null = null;

  if (parsed.kind === "lb") {
    profile = await readProfileRow(db, { id: parsed.id });
    if (!profile) return null;
    const email = normalizeEmail(profile.email) ?? profile.email.trim().toLowerCase();
    const [acctRes, personByEmailRes] = await Promise.all([
      db.from("chat_accounts").select("id, longboard_user_id, created_at").eq("longboard_user_id", profile.id).maybeSingle(),
      db.from("member_people").select("*").eq("email", email).maybeSingle(),
    ]);
    chatAccount = (acctRes.data as ChatAccountRow | null) ?? null;
    person = (personByEmailRes.data as MemberPerson | null) ?? null;
    if (!person && chatAccount) {
      const personByAcct = await db.from("member_people").select("*").eq("chat_account_id", chatAccount.id).maybeSingle();
      person = (personByAcct.data as MemberPerson | null) ?? null;
    }
  } else if (parsed.kind === "mp") {
    const personRes = await db.from("member_people").select("*").eq("id", parsed.id).maybeSingle();
    person = (personRes.data as MemberPerson | null) ?? null;
    if (!person) return null;
    const email = normalizeEmail(person.email) ?? person.email.trim().toLowerCase();
    const [profFromEmail, acctFromPerson] = await Promise.all([
      readProfileRow(db, { email }),
      person.chat_account_id
        ? db.from("chat_accounts").select("id, longboard_user_id, created_at").eq("id", person.chat_account_id).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]);
    profile = profFromEmail;
    chatAccount = (acctFromPerson.data as ChatAccountRow | null) ?? null;
    if (!profile && chatAccount?.longboard_user_id) {
      profile = await readProfileRow(db, { id: chatAccount.longboard_user_id });
    }
    if (!chatAccount && profile) {
      const acctFromLb = await db
        .from("chat_accounts")
        .select("id, longboard_user_id, created_at")
        .eq("longboard_user_id", profile.id)
        .maybeSingle();
      chatAccount = (acctFromLb.data as ChatAccountRow | null) ?? null;
    }
  } else {
    const acctRes = await db.from("chat_accounts").select("id, longboard_user_id, created_at").eq("id", parsed.id).maybeSingle();
    chatAccount = (acctRes.data as ChatAccountRow | null) ?? null;
    if (!chatAccount) return null;
    if (chatAccount.longboard_user_id) {
      profile = await readProfileRow(db, { id: chatAccount.longboard_user_id });
    }
    const personRes = await db.from("member_people").select("*").eq("chat_account_id", chatAccount.id).maybeSingle();
    person = (personRes.data as MemberPerson | null) ?? null;
    if (!person && profile) {
      const email = normalizeEmail(profile.email) ?? profile.email.trim().toLowerCase();
      const byEmail = await db.from("member_people").select("*").eq("email", email).maybeSingle();
      person = (byEmail.data as MemberPerson | null) ?? null;
    }
  }

  const canonicalKey = profile ? `lb:${profile.id}` : person ? `mp:${person.id}` : `ca:${chatAccount!.id}`;
  const chatAccountId = chatAccount?.id ?? person?.chat_account_id ?? null;
  const email = normalizeEmail(profile?.email ?? person?.email ?? null);

  const productEmail = person?.email ?? email;
  const productsRead = person
    ? await db.from("member_directory_products").select("product_key,tagged").eq("person_id", person.id).order("product_key")
    : { data: [], error: null };
  if (productsRead.error) throw new Error("members_unavailable");
  const products = (productsRead.data ?? []).map(({ product_key, tagged }) => ({
    key: product_key, label: productLabel(product_key), tagged,
  }));

  // Load tags, entitlements, purchases, chat profile, bot record, ShortScout copy, active keys, and history in parallel.
  const [
    tagsRes,
    entitlementsRes,
    purchasesRes,
    chatMemberRes,
    botRes,
    shortscoutRpcRes,
    directSsRes,
    linkedSsRes,
    activeKeysRpcRes,
    logByUserRes,
    logByPersonRes,
    logByEmailRes,
  ] = await Promise.all([
    profile
      ? db.from("user_tags").select("tag").eq("user_id", profile.id)
      : Promise.resolve({ data: [], error: null }),
    person
      ? db.from("member_entitlements").select("*").eq("person_id", person.id).order("created_at", { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    person
      ? db.from("member_purchases").select("*").eq("person_id", person.id).order("created_at", { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    chatAccountId
      ? db
          .from("longboard_chat_members")
          .select("id, user_id, display_name, created_at")
          .eq("user_id", chatAccountId)
          .is("merged_into", null)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    chatAccountId
      ? db.from("chat_bot_accounts").select("account_id, allowed_rooms").eq("account_id", chatAccountId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    chatAccountId
      ? db.rpc("chat_member_manager_shortscout", { p_account: chatAccountId })
      : Promise.resolve({ data: { mode: "absent" }, error: null }),
    chatAccountId
      ? db
          .from("chat_provider_identities")
          .select("subject")
          .eq("account_id", chatAccountId)
          .eq("provider", "shortscout")
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    chatAccountId
      ? db
          .from("chat_shortscout_membership_links")
          .select("subject")
          .eq("lb_account_id", chatAccountId)
          .is("revoked_at", null)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    chatAccountId
      ? db.rpc("member_account_entitlements", { p_account: chatAccountId })
      : email
        ? db.rpc("member_email_entitlements", { p_email: email })
        : Promise.resolve({ data: [], error: null }),
    profile
      ? db
          .from("chat_member_manager_log")
          .select("id, actor_user_id, actor_email, action, subject, note, created_at")
          .eq("target_user_id", profile.id)
          .order("created_at", { ascending: false })
          .limit(10)
      : Promise.resolve({ data: [], error: null }),
    person
      ? db
          .from("chat_member_manager_log")
          .select("id, actor_user_id, actor_email, action, subject, note, created_at")
          .eq("target_person_id", person.id)
          .order("created_at", { ascending: false })
          .limit(10)
      : Promise.resolve({ data: [], error: null }),
    email
      ? db
          .from("chat_member_manager_log")
          .select("id, actor_user_id, actor_email, action, subject, note, created_at")
          .eq("target_email", email)
          .order("created_at", { ascending: false })
          .limit(10)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (tagsRes.error || entitlementsRes.error || purchasesRes.error || chatMemberRes.error || botRes.error) {
    throw new Error("members_unavailable");
  }

  const tags = [...new Set(((tagsRes.data ?? []) as { tag: string }[]).map((r) => r.tag))].sort();
  const rawEntitlements = (entitlementsRes.data ?? []) as MemberEntitlement[];
  const rawPurchases = (purchasesRes.data ?? []) as MemberPurchase[];
  const chatMember = (chatMemberRes.data as ChatMemberRow | null) ?? null;
  const botRow = (botRes.data as BotRow | null) ?? null;

  // Look up human-readable names/emails for anyone who granted entitlements by hand or wrote log rows.
  const actorIds = new Set<string>();
  for (const e of rawEntitlements) {
    if (e.granted_by_user && UUID_RE.test(e.granted_by_user)) actorIds.add(e.granted_by_user);
  }
  type RawLogRow = {
    id: string;
    actor_user_id: string | null;
    actor_email: string | null;
    action: MemberLogAction;
    subject: string;
    note: string | null;
    created_at: string;
  };
  const logById = new Map<string, RawLogRow>();
  for (const list of [logByUserRes.data, logByPersonRes.data, logByEmailRes.data]) {
    for (const row of (list ?? []) as RawLogRow[]) {
      logById.set(row.id, row);
      if (row.actor_user_id && UUID_RE.test(row.actor_user_id)) actorIds.add(row.actor_user_id);
    }
  }

  const actorLabels = new Map<string, string>();
  if (actorIds.size) {
    const ids = [...actorIds];
    const [actorProfs, actorMembers] = await Promise.all([
      db.from("profiles").select("id, email").in("id", ids),
      db.from("longboard_chat_members").select("user_id, display_name").is("merged_into", null).in("user_id", ids),
    ]);
    for (const p of (actorProfs.data ?? []) as { id: string; email: string }[]) {
      actorLabels.set(p.id, p.email);
    }
    for (const m of (actorMembers.data ?? []) as { user_id: string; display_name: string }[]) {
      const em = actorLabels.get(m.user_id);
      actorLabels.set(m.user_id, em ? `${m.display_name} (${em})` : m.display_name);
    }
  }

  // ShortScout state via the EXACT same copy reader used by requireChatUser.
  const rawShortScout = shortscoutRpcRes.error
    ? null
    : (shortscoutRpcRes.data as { mode?: string; binding?: { subject?: string; bridged?: boolean } } | null);
  const directShortScoutSubject =
    !directSsRes.error && typeof (directSsRes.data as { subject?: unknown } | null)?.subject === "string"
      ? (directSsRes.data as { subject: string }).subject.trim() || null
      : null;
  const linkedShortScoutSubject =
    !linkedSsRes.error && typeof (linkedSsRes.data as { subject?: unknown } | null)?.subject === "string"
      ? (linkedSsRes.data as { subject: string }).subject.trim() || null
      : null;
  const bindingSubject =
    typeof rawShortScout?.binding?.subject === "string" && rawShortScout.binding.subject.trim()
      ? rawShortScout.binding.subject.trim()
      : null;
  const shortscoutUserId = bindingSubject ?? directShortScoutSubject ?? linkedShortScoutSubject;
  const renewal = shortScoutFromCopy(rawShortScout as Parameters<typeof shortScoutFromCopy>[0]);
  const hasShortScoutBinding =
    Boolean(rawShortScout && rawShortScout.mode && rawShortScout.mode !== "absent") || Boolean(shortscoutUserId);
  const shortscoutLevel = renewal.identity?.membership_level ?? null;
  let shortscoutStatus: ShortScoutDisplayStatus = "not_linked";
  if (shortscoutRpcRes.error || renewal.unavailable) {
    // The lookup failed, or the nightly copy has no current answer: say so, never "None".
    shortscoutStatus = "unknown";
  } else if (hasShortScoutBinding) {
    if (shortscoutLevel === "mastermind") shortscoutStatus = "mastermind";
    else if (isPaidShortScoutLevel(shortscoutLevel)) shortscoutStatus = "paid";
    else shortscoutStatus = "none";
  }
  const shortscoutSignInOnly = !profile && !person && hasShortScoutBinding;

  // Compute exact active entitlements & rooms via the shared buildChatEntitlements function.
  const now = Date.now();
  const activeMemberKeys = activeKeysRpcRes.error
    ? [...new Set(rawEntitlements.filter((e) => entitlementActive(e, now)).map((e) => e.entitlement_key))].sort()
    : memberKeys(activeKeysRpcRes.data);

  const hasBoardroomTag = tags.some((tag) => (BOARDROOM_COHORT_TAGS as readonly string[]).includes(tag));
  const chatAccess = buildChatEntitlements({
    longboard: Boolean(profile),
    boardroom: hasBoardroomTag,
    role: profile?.role ?? null,
    shortscoutLevel,
    member: activeMemberKeys,
    botRooms: botRow ? (botRow.allowed_rooms ?? []) : null,
  });
  const roomGroups = roomsBySidebarGroup(chatAccess);

  const accessRows: MemberAccessRow[] = rawEntitlements.map((e) => {
    const active = entitlementActive(e, now);
    return {
      id: e.id,
      key: e.entitlement_key,
      label: accessLabel(e.entitlement_key),
      source: e.granted_by,
      sourceLabel: accessSourceLabel(e.granted_by),
      grantedByLabel:
        e.granted_by === "admin" && e.granted_by_user
          ? actorLabels.get(e.granted_by_user) ?? "Support team"
          : null,
      grantedAt: e.granted_by === "admin" ? (e.created_at ?? e.starts_at) : null,
      endsAt: e.ends_at,
      note: e.note,
      active,
      removed: Boolean(e.revoked_at),
      stateLabel: accessStateLabel({
        active,
        revoked_at: e.revoked_at,
        revoked_reason: e.revoked_reason,
        revoked_by: e.revoked_by,
      }),
      canRemove: !e.revoked_at && !botRow,
    };
  });

  const purchases: MemberPurchaseRow[] = rawPurchases.map((p) => ({
    id: p.id,
    productLabel: productLabel(p.product_key),
    kind: p.kind,
    status: p.status,
    amount: p.amount,
    currency: p.currency,
    livemode: p.livemode,
    currentPeriodEnd: p.current_period_end,
    cancelAtPeriodEnd: p.cancel_at_period_end,
    canceled: p.canceled,
    refunded: p.refunded,
    refundedAmount: p.refunded_amount,
    dispute: (() => {
      const label = disputeLabel(p);
      return label && p.dispute_status
        ? { status: p.dispute_status, label, disputedAt: p.disputed_at ?? null, evidenceDueBy: p.dispute_evidence_due_by ?? null }
        : null;
    })(),
    createdAt: p.created_at,
  }));

  const history: MemberHistoryRow[] = [...logById.values()]
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .slice(0, 10)
    .map((row) => ({
      id: row.id,
      action: row.action,
      description: historyActionLabel(row.action, row.subject),
      actorLabel: (row.actor_user_id && actorLabels.get(row.actor_user_id)) ?? row.actor_email ?? "Support team",
      note: row.note,
      createdAt: row.created_at,
    }));

  return {
    memberKey: canonicalKey,
    longboardUserId: profile?.id ?? null,
    personId: person?.id ?? null,
    chatAccountId,
    name: person?.name ?? null,
    email,
    displayName: chatMember?.display_name ?? null,
    joinedAt: earliestIso([profile?.created_at, person?.created_at, chatAccount?.created_at, chatMember?.created_at]),
    signInMethods: computeSignInMethods({
      hasLongboard: Boolean(profile),
      hasShortScout: hasShortScoutBinding,
      hasMemberPerson: !!person && (!person.directory_created || !!person.chat_account_id || activeMemberKeys.length > 0),
    }),
    hasChatProfile: Boolean(chatMember),
    isBot: Boolean(botRow),
    products,
    productEmail,
    tags,
    canEditTags: Boolean(profile) && !botRow,
    access: accessRows,
    canGrantAccess: Boolean(email) && !botRow,
    shortscout: {
      status: shortscoutStatus,
      label: shortscoutSignInOnly
        ? shortScoutSignInLevelLabel(shortscoutStatus)
        : shortScoutStatusLabel(shortscoutStatus),
      note: "Managed on the ShortScout site.",
      userId: shortscoutUserId,
      signInOnly: shortscoutSignInOnly,
    },
    roomGroups,
    purchases,
    welcome: person && (!person.directory_created || purchases.length || accessRows.some(row => row.active))
      ? {
          personId: person.id,
          status: person.welcome_status ?? null,
          kind: person.welcome_kind ?? null,
          sentAt: person.welcome_sent_at ?? null,
        }
      : null,
    history,
  };
}

/** Ordered access options for the Give access picker: known keys first, plus any DB-seeded keys. */
export async function knownEntitlementKeys(db: SupabaseClient): Promise<string[]> {
  const { data, error } = await db.from("member_product_entitlements").select("entitlement_key");
  if (error) throw new Error("members_unavailable");
  const fromDb = new Set(((data ?? []) as { entitlement_key: string }[]).map((r) => r.entitlement_key));
  const ordered: string[] = [...KNOWN_ACCESS_KEYS];
  for (const key of [...fromDb].sort()) {
    if (!ordered.includes(key)) ordered.push(key);
  }
  return ordered;
}

export async function knownAccessOptions(db: SupabaseClient): Promise<{ key: string; label: string }[]> {
  const keys = await knownEntitlementKeys(db);
  return keys.map((key) => ({ key, label: accessLabel(key) }));
}

/** Distinct tags currently in use plus baseline KNOWN_MEMBER_TAGS. */
export async function knownTagsList(db: SupabaseClient): Promise<string[]> {
  const { data, error } = await db.from("user_tags").select("tag");
  if (error) throw new Error("members_unavailable");
  const tags = new Set<string>(KNOWN_MEMBER_TAGS);
  for (const row of (data ?? []) as { tag: string }[]) {
    if (typeof row.tag === "string" && row.tag.trim()) tags.add(row.tag.trim());
  }
  const baseline = new Set<string>(KNOWN_MEMBER_TAGS);
  const extras = [...tags].filter((t) => !baseline.has(t)).sort();
  return [...KNOWN_MEMBER_TAGS, ...extras];
}

/** Returns true if the target user or email belongs to a chat_bot_accounts row. */
export async function isBotTarget(
  db: SupabaseClient,
  target: { userId?: string | null; email?: string | null; chatAccountId?: string | null },
): Promise<boolean> {
  const accountIds = new Set<string>();
  if (target.chatAccountId) accountIds.add(target.chatAccountId);
  if (target.userId) {
    accountIds.add(target.userId);
    const { data } = await db.from("chat_accounts").select("id").eq("longboard_user_id", target.userId).maybeSingle();
    if (data?.id) accountIds.add(data.id as string);
  }
  if (target.email) {
    const email = normalizeEmail(target.email);
    if (email) {
      const [prof, person] = await Promise.all([
        db.from("profiles").select("id").eq("email", email).maybeSingle(),
        db.from("member_people").select("chat_account_id").eq("email", email).maybeSingle(),
      ]);
      if (prof.data?.id) {
        accountIds.add(prof.data.id as string);
        const acct = await db.from("chat_accounts").select("id").eq("longboard_user_id", prof.data.id).maybeSingle();
        if (acct.data?.id) accountIds.add(acct.data.id as string);
      }
      if (person.data?.chat_account_id) accountIds.add(person.data.chat_account_id as string);
    }
  }
  if (accountIds.size === 0) return false;
  const { data, error } = await db.from("chat_bot_accounts").select("account_id").in("account_id", [...accountIds]);
  if (error) return true; // Fail closed on lookup error.
  return (data ?? []).length > 0;
}

export async function resolveMemberKeyByEmail(db: SupabaseClient, email: string): Promise<string | null> {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  const [prof, person] = await Promise.all([
    db.from("profiles").select("id").eq("email", normalized).maybeSingle(),
    db.from("member_people").select("id").eq("email", normalized).maybeSingle(),
  ]);
  if (prof.data?.id) return `lb:${prof.data.id}`;
  if (person.data?.id) return `mp:${person.data.id}`;
  return null;
}

export async function recordMemberManagerLog(
  db: SupabaseClient,
  entry: {
    actorUserId: string;
    actorEmail: string;
    targetUserId?: string | null;
    targetPersonId?: string | null;
    targetChatAccountId?: string | null;
    targetEmail?: string | null;
    action: MemberLogAction;
    subject: string;
    note?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  const { error } = await db.from("chat_member_manager_log").insert({
    actor_user_id: entry.actorUserId,
    actor_email: normalizeEmail(entry.actorEmail) ?? entry.actorEmail,
    target_user_id: entry.targetUserId ?? null,
    target_person_id: entry.targetPersonId ?? null,
    target_chat_account_id: entry.targetChatAccountId ?? null,
    target_email: normalizeEmail(entry.targetEmail ?? null),
    action: entry.action,
    subject: entry.subject.trim().slice(0, 120),
    note: entry.note ? entry.note.trim().slice(0, 500) || null : null,
    metadata: entry.metadata ?? {},
  });
  if (error) throw new Error("log_write_failed");
}

export async function searchProduct(db: SupabaseClient, product: string, query: string, offset: number): Promise<MemberSearchResult> {
  const { data, error } = await db.rpc("member_search_product", {
    p_product: product, p_query: query.trim().slice(0, 120), p_offset: offset,
  });
  if (error || !Array.isArray(data)) throw new Error("members_unavailable");
  const members = data.map((row) => ({
    memberKey: `mp:${row.id}`, name: row.name, email: row.email, displayName: row.display_name,
    signInMethods: computeSignInMethods({ hasLongboard: row.lb, hasShortScout: row.ss, hasMemberPerson: row.email_link }),
    hasChatProfile: !!row.display_name, isBot: false,
  }));
  const total = Number(data[0]?.total ?? 0);
  return { members, total, more: Math.max(0, total - offset - members.length), moreIsFloor: false };
}
