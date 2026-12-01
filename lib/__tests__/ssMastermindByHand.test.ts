import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  claims: vi.fn(),
  rpc: vi.fn(),
  cookie: vi.fn(),
  authorization: null as string | null,
  managerAuth: vi.fn(),
  calls: [] as { table: string; op: string; value?: unknown }[],
  rows: {} as Record<string, unknown[]>,
  forgetAll: vi.fn(),
  removePerson: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getClaims: m.claims } }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: m.cookie }),
  headers: async () => ({ get: (name: string) => (name === "authorization" ? m.authorization : null) }),
}));
vi.mock("@/lib/memberManagerAuth", () => ({ requireMemberManager: m.managerAuth }));
vi.mock("@/lib/chatSessionCache", async (original) => ({
  ...(await original<typeof import("@/lib/chatSessionCache")>()),
  forgetAllChatSessions: m.forgetAll,
}));
vi.mock("@/lib/chatStageRemove", () => ({
  removeStagePersonAfterResponse: m.removePerson,
}));
vi.mock("@/lib/chatAdmin", () => {
  const query = (table: string) => {
    const chain: Record<string, unknown> = {};
    const filters: { op: string; col: string; val: unknown }[] = [];
    const filtered = () => {
      const base = (m.rows[table] ?? []) as Record<string, unknown>[];
      return base.filter((row) =>
        filters.every((f) => {
          if (!(f.col in row)) return true;
          const v = row[f.col];
          if (f.op === "eq") return v === f.val;
          if (f.op === "in") return Array.isArray(f.val) && f.val.includes(v);
          return true;
        }),
      );
    };
    const result = () => Promise.resolve({ data: filtered(), error: null });
    for (const name of ["select", "order", "limit", "ilike", "in", "eq", "is"]) {
      chain[name] = (...args: unknown[]) => {
        m.calls.push({ table, op: name, value: args });
        if (name === "eq" || name === "in") filters.push({ op: name, col: args[0] as string, val: args[1] });
        return chain;
      };
    }
    chain.insert = (value: unknown) => (m.calls.push({ table, op: "insert", value }), chain);
    chain.update = (value: unknown) => (m.calls.push({ table, op: "update", value }), chain);
    chain.upsert = (value: unknown) => (
      m.calls.push({ table, op: "upsert", value }),
      (m.rows[table] = Array.isArray(value)
        ? value
        : [{ id: "00000000-0000-4000-8000-0000000000aa", ...(value as object) }]),
      chain
    );
    chain.maybeSingle = () => Promise.resolve({ data: filtered()[0] ?? null, error: null });
    chain.single = () => Promise.resolve({ data: filtered()[0] ?? { id: "new-ent" }, error: null });
    chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => result().then(resolve, reject);
    return chain;
  };
  return {
    createChatAdminClient: () => ({
      from: query,
      rpc: (...args: unknown[]) => {
        const res = m.rpc(...args);
        return Object.assign(res, { abortSignal: () => res });
      },
    }),
    requestOriginAllowed: () => true,
  };
});

import { allowedChatRooms, canUseDirectMessages } from "@/lib/chatAccess";
import { buildChatEntitlements, canLinkShortScout, requireChatUser } from "@/lib/chatAuth";
import { ENTITLEMENTS } from "@/lib/memberAccess";
import { KNOWN_ACCESS_KEYS, accessLabel, roomsBySidebarGroup } from "@/lib/members/labels";
import { POST as grantEntitlement } from "@/app/api/admin/members/entitlements/route";

const USER_ID = "00000000-0000-4000-8000-000000058010";
const PERSON_ID = "00000000-0000-4000-8000-000000058011";
const MANAGER = {
  ok: true,
  user: { id: "00000000-0000-4000-8000-000000058001", email: "manager@example.test", role: "admin" },
};

beforeEach(() => {
  vi.clearAllMocks();
  m.calls = [];
  m.authorization = null;
  m.cookie.mockReturnValue(undefined);
  m.claims.mockResolvedValue({ data: { claims: { sub: USER_ID, session_id: "sess-580" } }, error: null });
  m.managerAuth.mockResolvedValue(MANAGER);
  m.rows = {
    profiles: [{ id: USER_ID, email: "member@example.test", role: "user" }],
    member_people: [{ id: PERSON_ID, email: "member@example.test", name: "Sample Member", chat_account_id: null }],
    chat_bot_accounts: [],
    member_entitlements: [],
    chat_member_manager_log: [],
  };
});

describe("#580 buildChatEntitlements & allowedChatRooms for ss-mastermind", () => {
  it("opens all SS Mastermind rooms without granting Longboard, Boardroom, or admin", () => {
    const access = buildChatEntitlements({
      longboard: false,
      boardroom: false,
      role: "admin", // ignored without longboard
      shortscoutLevel: null,
      member: [ENTITLEMENTS.ssMastermind],
    });
    expect(access.shortscout).toBe(true);
    expect(access.shortscoutMember).toBe(true);
    expect(access.longboard).toBe(false);
    expect(access.boardroom).toBe(false);
    expect(access.admin).toBe(false);
    expect(canUseDirectMessages(access)).toBe(true);

    const rooms = allowedChatRooms(access);
    for (const ssRoom of ["shortscout", "ss-announcements", "ss-recordings", "ai-insights", "rockwell", "rockwell-announcements", "options-alerts", "ic-chat", "ic-webinar", "ic-announcements", "short-selling-news", "social", "public-webinar"]) {
      expect(rooms).toContain(ssRoom);
    }
    for (const forbidden of ["main", "lb-announcements", "lb-recordings", "admins"]) {
      expect(rooms).not.toContain(forbidden);
    }
  });

  it("bots never receive ss-mastermind access", () => {
    const bot = buildChatEntitlements({
      longboard: false,
      boardroom: false,
      shortscoutLevel: "mastermind",
      member: [ENTITLEMENTS.ssMastermind],
      botRooms: ["gainers"],
    });
    expect(bot.shortscout).toBe(false);
    expect(bot.shortscoutMember).toBe(false);
    expect(allowedChatRooms(bot)).toEqual(["gainers"]);
  });

  it("matches real mastermind exactly for hand-given only and hand-given + Rockwell, and gives nothing when expired/revoked (absent)", () => {
    const realMastermind = buildChatEntitlements({ longboard: false, boardroom: false, shortscoutLevel: "mastermind" });
    const handOnly = buildChatEntitlements({ longboard: false, boardroom: false, member: [ENTITLEMENTS.ssMastermind] });
    const handPlusRockwell = buildChatEntitlements({
      longboard: false,
      boardroom: false,
      member: [ENTITLEMENTS.ssMastermind, ENTITLEMENTS.rockwell],
    });
    const neither = buildChatEntitlements({ longboard: false, boardroom: false, member: [] });

    expect(allowedChatRooms(handOnly)).toEqual(allowedChatRooms(realMastermind));
    expect(allowedChatRooms(handPlusRockwell)).toEqual(allowedChatRooms(realMastermind));
    expect(allowedChatRooms(neither)).toEqual([]);
    expect(neither.shortscout).toBe(false);
    expect(neither.shortscoutMember).toBe(false);
  });

  it("Member Management room preview shows SS Mastermind rooms for a hand-given grant", () => {
    const access = buildChatEntitlements({
      longboard: true,
      boardroom: false,
      role: "user",
      shortscoutLevel: null,
      member: [ENTITLEMENTS.ssMastermind],
    });
    const groups = roomsBySidebarGroup(access);
    const ss = groups.find((g) => g.label === "SS Mastermind");
    expect(ss?.rooms.map((r) => r.slug)).toEqual([
      "shortscout",
      "ai-insights",
      "short-selling-news",
      "ss-announcements",
      "ss-recordings",
    ]);
    expect(KNOWN_ACCESS_KEYS).toContain("ss-mastermind");
    expect(accessLabel("ss-mastermind")).toBe("SS Mastermind rooms");
  });
});

describe("#580 the verified ShortScout level & canLinkShortScout across all four cases", () => {
  const mockLongboard = (opts: { shortscout: unknown; member: string[] }) => {
    m.rpc.mockResolvedValue({
      data: {
        mode: "ok",
        user: { id: USER_ID, email: "member@example.test", role: "user" },
        boardroom: false,
        shortscout: opts.shortscout,
        member: opts.member,
      },
      error: null,
    });
  };

  it("hand-given only (LB account, no ShortScout link): no verified ShortScout level and canLinkShortScout is true", async () => {
    mockLongboard({ shortscout: { mode: "absent" }, member: [ENTITLEMENTS.ssMastermind] });
    const auth = await requireChatUser();
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;
    expect(auth.access.shortscout).toBe(true);
    expect(auth.shortScoutLevel ?? null).toBeNull();
    expect(canLinkShortScout(auth)).toBe(true);
  });

  it("hand-given + Rockwell (LB account, no ShortScout link): no verified ShortScout level and canLinkShortScout is true", async () => {
    mockLongboard({ shortscout: { mode: "absent" }, member: [ENTITLEMENTS.ssMastermind, ENTITLEMENTS.rockwell] });
    const auth = await requireChatUser();
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;
    expect(auth.access.shortscout).toBe(true);
    expect(auth.shortScoutLevel ?? null).toBeNull();
    expect(canLinkShortScout(auth)).toBe(true);
  });

  it("real mastermind (LB account + bridged ShortScout): the verified level is mastermind and canLinkShortScout is false", async () => {
    mockLongboard({
      shortscout: {
        mode: "ready",
        decision: "allow",
        level: "mastermind",
        binding: { subject: "00000000-0000-4000-8000-000000058099", bridged: true, source_account_id: "00000000-0000-4000-8000-000000058099" },
      },
      member: [],
    });
    const auth = await requireChatUser();
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;
    expect(auth.access.shortscout).toBe(true);
    expect(auth.shortScoutLevel).toBe("mastermind");
    expect(canLinkShortScout(auth)).toBe(false);
  });

  it("neither (LB account, no ShortScout link, no ss-mastermind): no verified ShortScout level and canLinkShortScout is true", async () => {
    mockLongboard({ shortscout: { mode: "absent" }, member: [] });
    const auth = await requireChatUser();
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;
    expect(auth.access.shortscout).toBe(false);
    expect(auth.shortScoutLevel ?? null).toBeNull();
    expect(canLinkShortScout(auth)).toBe(true);
  });

  it("club/email-link session with hand-given ss-mastermind: no verified ShortScout level and canLinkShortScout is false", async () => {
    m.claims.mockResolvedValue({ data: null, error: null });
    m.cookie.mockReturnValue({ value: "t".repeat(43) });
    m.rpc.mockResolvedValue({
      data: {
        mode: "ok",
        account: USER_ID,
        longboard: false,
        role: null,
        boardroom: false,
        shortscout: { mode: "absent" },
        member: [ENTITLEMENTS.ssMastermind],
      },
      error: null,
    });
    const auth = await requireChatUser();
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;
    expect(auth.access.shortscout).toBe(true);
    expect(auth.shortScoutLevel ?? null).toBeNull();
    expect(canLinkShortScout(auth)).toBe(false);
  });
});

describe("#580 POST /api/admin/members/entitlements for ss-mastermind", () => {
  const postReq = (body: unknown) =>
    new NextRequest("https://chat.robbooker.com/api/admin/members/entitlements", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://chat.robbooker.com" },
      body: JSON.stringify(body),
    });

  it("rejects ss-mastermind without an end date with 400 end_date_required", async () => {
    for (const ends_at of [undefined, null, "", "   "]) {
      const res = await grantEntitlement(postReq({ email: "member@example.test", key: "ss-mastermind", ends_at }));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "end_date_required" });
    }
    expect(m.calls.filter((c) => c.table === "member_entitlements" && c.op === "insert")).toHaveLength(0);
  });

  it("rejects ss-mastermind with a past or invalid date with 400 end_date_required", async () => {
    for (const ends_at of ["2020-01-01", "not-a-date"]) {
      const res = await grantEntitlement(postReq({ email: "member@example.test", key: "ss-mastermind", ends_at }));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "end_date_required" });
    }
  });

  it("grants ss-mastermind with a valid future date (200) and writes a History row", async () => {
    const future = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    const res = await grantEntitlement(
      postReq({ email: "member@example.test", key: "ss-mastermind", ends_at: future, note: "Webinar grace period" }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.entitlement).toBeTruthy();
    expect(m.forgetAll).toHaveBeenCalledTimes(1);

    const entInsert = m.calls.find((c) => c.table === "member_entitlements" && c.op === "insert");
    expect(entInsert?.value).toMatchObject({
      entitlement_key: "ss-mastermind",
      granted_by: "admin",
      note: "Webinar grace period",
    });

    const logInsert = m.calls.find((c) => c.table === "chat_member_manager_log" && c.op === "insert");
    expect(logInsert?.value).toMatchObject({
      action: "access_grant",
      subject: "ss-mastermind",
      note: "Webinar grace period",
    });
  });

  it("refuses a non-manager with 403", async () => {
    m.managerAuth.mockResolvedValue({ ok: false, status: 403, error: "member_manager_only" });
    const future = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    const res = await grantEntitlement(postReq({ email: "member@example.test", key: "ss-mastermind", ends_at: future }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "member_manager_only" });
  });
});
