import { beforeEach, describe, expect, it, vi } from "vitest";
// #384 / #574: the Member Management API is for named member managers only, uses POST for search,
// logs every mutation, refuses bot edits, and validates inputs.
const m = vi.hoisted(() => ({
  auth: vi.fn(),
  calls: [] as { table: string; op: string; value?: unknown }[],
  rows: {} as Record<string, unknown[]>,
  rpc: vi.fn(),
  forgetUser: vi.fn(),
  forgetAll: vi.fn(),
  removeViewer: vi.fn(),
  removePerson: vi.fn(),
}));

vi.mock("@/lib/memberManagerAuth", () => ({ requireMemberManager: m.auth }));
vi.mock("@/lib/chatSessionCache", async (original) => ({
  ...(await original<typeof import("@/lib/chatSessionCache")>()),
  forgetChatUser: m.forgetUser,
  forgetAllChatSessions: m.forgetAll,
}));
vi.mock("@/lib/chatStageRemove", () => ({
  removeStageViewerAfterResponse: m.removeViewer,
  removeStagePersonAfterResponse: m.removePerson,
}));
vi.mock("@/lib/chatAdmin", () => {
  const query = (table: string) => {
    const chain: Record<string, unknown> = {};
    const result = () => Promise.resolve({ data: m.rows[table] ?? [], error: null });
    for (const name of ["select", "order", "limit", "ilike", "in", "eq", "is"]) {
      chain[name] = (...args: unknown[]) => (m.calls.push({ table, op: name, value: args }), chain);
    }
    chain.insert = (value: unknown) => (m.calls.push({ table, op: "insert", value }), chain);
    chain.update = (value: unknown) => (m.calls.push({ table, op: "update", value }), chain);
    chain.delete = () => (m.calls.push({ table, op: "delete" }), chain);
    chain.upsert = (value: unknown) => (
      m.calls.push({ table, op: "upsert", value }),
      (m.rows[table] = [{ id: "00000000-0000-4000-8000-0000000000aa", ...(value as object) }]),
      chain
    );
    chain.maybeSingle = () => Promise.resolve({ data: (m.rows[table] ?? [])[0] ?? null, error: null });
    chain.single = () => Promise.resolve({ data: (m.rows[table] ?? [])[0] ?? { id: "new" }, error: null });
    chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => result().then(resolve, reject);
    return chain;
  };
  return {
    createChatAdminClient: () => ({ from: query, rpc: m.rpc }),
    requestOriginAllowed: (r: Request) =>
      !r.headers.get("origin") || r.headers.get("origin") === "https://chat.robbooker.com",
  };
});

import { GET, POST as search } from "@/app/api/admin/members/route";
import { POST as detail } from "@/app/api/admin/members/detail/route";
import { PATCH, POST as grantEntitlement } from "@/app/api/admin/members/entitlements/route";
import { DELETE as removeTag, POST as addTag } from "@/app/api/admin/members/tags/route";
import { NextRequest } from "next/server";

const manager = {
  ok: true,
  user: { id: "00000000-0000-4000-8000-000000000001", email: "liz@example.test", role: "admin" },
};
const TARGET_USER = "00000000-0000-4000-8000-000000000022";
const PERSON_ID = "00000000-0000-4000-8000-000000000033";

const req = (path: string, method: string, body?: unknown, origin = "https://chat.robbooker.com") =>
  new NextRequest(`https://chat.robbooker.com${path}`, {
    method,
    headers: { "content-type": "application/json", host: "chat.robbooker.com", origin },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  m.calls = [];
  m.rows = {
    profiles: [{ id: TARGET_USER, email: "buyer@example.test", role: "user", created_at: "2026-11-01T00:00:00Z" }],
    member_people: [
      {
        id: PERSON_ID,
        email: "buyer@example.test",
        name: "Buyer One",
        stripe_customer_id: null,
        chat_account_id: null,
        created_at: "2026-11-01T00:00:00Z",
      },
    ],
    member_purchases: [],
    member_entitlements: [
      {
        id: "00000000-0000-4000-8000-0000000000e1",
        person_id: PERSON_ID,
        entitlement_key: "gainers",
        starts_at: "2026-11-01T00:00:00Z",
        ends_at: null,
        revoked_at: null,
        granted_by: "stripe",
      },
    ],
    member_product_entitlements: [{ entitlement_key: "reader" }, { entitlement_key: "gainers" }],
    user_tags: [{ tag: "boardroom-cohort-1" }],
    longboard_chat_members: [],
    chat_accounts: [],
    chat_provider_identities: [],
    chat_shortscout_membership_links: [],
    chat_bot_accounts: [],
    chat_member_manager_log: [],
  };
  m.rpc.mockResolvedValue({ data: [], error: null });
  m.auth.mockResolvedValue(manager);
});

describe("auth", () => {
  it.each([
    [{ ok: false, status: 401, error: "unauthenticated" }, 401],
    [{ ok: false, status: 403, error: "member_manager_only" }, 403],
  ])("refuses %o on every route", async (result, status) => {
    m.auth.mockResolvedValue(result);
    expect((await GET(req("/api/admin/members", "GET"))).status).toBe(status);
    expect((await search(req("/api/admin/members", "POST", { query: "buyer" }))).status).toBe(status);
    expect((await detail(req("/api/admin/members/detail", "POST", { memberKey: `lb:${TARGET_USER}` }))).status).toBe(status);
    expect((await addTag(req("/api/admin/members/tags", "POST", { userId: TARGET_USER, tag: "boardroom-cohort-1" }))).status).toBe(status);
    expect((await removeTag(req("/api/admin/members/tags", "DELETE", { userId: TARGET_USER, tag: "boardroom-cohort-1" }))).status).toBe(status);
    expect((await grantEntitlement(req("/api/admin/members/entitlements", "POST", { email: "a@example.test", key: "gainers" }))).status).toBe(status);
    expect((await PATCH(req("/api/admin/members/entitlements", "PATCH", { action: "revoke", id: "00000000-0000-4000-8000-000000000009" }))).status).toBe(status);
    expect(m.calls).toEqual([]);
  });

  it("refuses another site's POST", async () => {
    expect((await search(req("/api/admin/members", "POST", { query: "buyer" }, "https://evil.example"))).status).toBe(403);
    expect((await grantEntitlement(req("/api/admin/members/entitlements", "POST", { email: "a@example.test", key: "gainers" }, "https://evil.example"))).status).toBe(403);
    expect((await addTag(req("/api/admin/members/tags", "POST", { userId: TARGET_USER, tag: "boardroom-cohort-1" }, "https://evil.example"))).status).toBe(403);
    expect(m.calls).toEqual([]);
  });
});

describe("member management routes", () => {
  it("GET returns plain access options and known tags without listing members", async () => {
    const res = await GET(req("/api/admin/members", "GET"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.accessOptions.map((o: { key: string; label: string }) => o.label)).toContain("Booker Stock Club room");
    expect(body.knownTags).toContain("boardroom-cohort-1");
    expect(body.members).toBeUndefined();
  });

  it("POST search returns empty without querying DB on blank query, and searches by name/email on non-empty query", async () => {
    const emptyRes = await search(req("/api/admin/members", "POST", { query: "   " }));
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({ members: [], total: 0, more: 0, moreIsFloor: false });
    expect(m.calls).toEqual([]);

    const res = await search(req("/api/admin/members", "POST", { query: "Buyer_" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.members).toEqual([]);
    expect(m.calls).toContainEqual({ table: "member_people", op: "ilike", value: ["email", "%Buyer\\_%"] });
    expect(m.calls).toContainEqual({ table: "member_people", op: "ilike", value: ["name", "%Buyer\\_%"] });
    expect(m.calls).toContainEqual({ table: "profiles", op: "ilike", value: ["email", "%Buyer\\_%"] });
    expect(m.calls).toContainEqual({ table: "longboard_chat_members", op: "ilike", value: ["display_name", "%Buyer\\_%"] });
  });

  it("grants access by hand, forgets sessions, and records an audit log row", async () => {
    m.rows.member_people = [];
    m.rows.profiles = [];
    const response = await grantEntitlement(
      req("/api/admin/members/entitlements", "POST", {
        email: " New@Example.test ",
        key: "rockwell",
        ends_at: "2099-01-01",
        note: "comp",
      }),
    );
    expect(response.status).toBe(200);
    expect(m.forgetAll).toHaveBeenCalledTimes(1);
    expect(m.calls).toContainEqual({
      table: "member_entitlements",
      op: "insert",
      value: expect.objectContaining({
        entitlement_key: "rockwell",
        granted_by: "admin",
        granted_by_user: manager.user.id,
        ends_at: "2099-01-01T00:00:00.000Z",
        note: "comp",
      }),
    });
    expect(m.calls).toContainEqual({
      table: "chat_member_manager_log",
      op: "insert",
      value: expect.objectContaining({
        actor_user_id: manager.user.id,
        action: "access_grant",
        subject: "rockwell",
        note: "comp",
      }),
    });
  });

  it("refuses granting access or editing tags on a bot account", async () => {
    m.rows.chat_bot_accounts = [{ account_id: TARGET_USER }];
    expect(
      (await grantEntitlement(req("/api/admin/members/entitlements", "POST", { email: "buyer@example.test", key: "rockwell" }))).status,
    ).toBe(403);
    expect(
      (await addTag(req("/api/admin/members/tags", "POST", { userId: TARGET_USER, tag: "boardroom-cohort-1" }))).status,
    ).toBe(403);
  });

  it("validates grant inputs", async () => {
    expect((await grantEntitlement(req("/api/admin/members/entitlements", "POST", { email: "nope", key: "reader" }))).status).toBe(400);
    expect((await grantEntitlement(req("/api/admin/members/entitlements", "POST", { email: "a@example.test", key: "Not A Key" }))).status).toBe(400);
    expect((await grantEntitlement(req("/api/admin/members/entitlements", "POST", { email: "a@example.test", key: "reader", ends_at: "2001-01-01" }))).status).toBe(400);
  });

  it("removes access, forgets sessions, removes stage person, and logs", async () => {
    m.rows.member_entitlements = [
      { id: "00000000-0000-4000-8000-000000000009", person_id: PERSON_ID, entitlement_key: "gainers" },
    ];
    expect(
      (await PATCH(req("/api/admin/members/entitlements", "PATCH", { action: "revoke", id: "00000000-0000-4000-8000-000000000009" }))).status,
    ).toBe(200);
    expect(m.forgetAll).toHaveBeenCalledTimes(1);
    expect(m.removePerson).toHaveBeenCalledWith(PERSON_ID);
    expect(m.calls).toContainEqual({
      table: "chat_member_manager_log",
      op: "insert",
      value: expect.objectContaining({ action: "access_remove", subject: "gainers" }),
    });
    expect((await PATCH(req("/api/admin/members/entitlements", "PATCH", { action: "delete", id: "00000000-0000-4000-8000-000000000009" }))).status).toBe(400);
    expect((await PATCH(req("/api/admin/members/entitlements", "PATCH", { action: "revoke", id: "x" }))).status).toBe(400);
    m.rows.member_entitlements = [];
    expect((await PATCH(req("/api/admin/members/entitlements", "PATCH", { action: "revoke", id: "00000000-0000-4000-8000-000000000009" }))).status).toBe(404);
  });

  it("adds and removes tags, forgets sessions, removes stage viewer on delete, and logs both", async () => {
    const added = await addTag(req("/api/admin/members/tags", "POST", { userId: TARGET_USER, tag: "boardroom-cohort-1" }));
    expect(added.status).toBe(200);
    expect(m.forgetUser).toHaveBeenCalledWith(TARGET_USER);
    expect(m.forgetAll).toHaveBeenCalledTimes(1);
    expect(m.calls).toContainEqual({
      table: "chat_member_manager_log",
      op: "insert",
      value: expect.objectContaining({ action: "tag_add", subject: "boardroom-cohort-1", target_user_id: TARGET_USER }),
    });

    vi.clearAllMocks();
    const removed = await removeTag(req("/api/admin/members/tags", "DELETE", { userId: TARGET_USER, tag: "boardroom-cohort-1" }));
    expect(removed.status).toBe(200);
    expect(m.forgetUser).toHaveBeenCalledWith(TARGET_USER);
    expect(m.forgetAll).toHaveBeenCalledTimes(1);
    expect(m.removeViewer).toHaveBeenCalledWith(TARGET_USER);
    expect(m.calls).toContainEqual({
      table: "chat_member_manager_log",
      op: "insert",
      value: expect.objectContaining({ action: "tag_remove", subject: "boardroom-cohort-1", target_user_id: TARGET_USER }),
    });
  });

  it("#574 refuses a tag that is not on the page's list, and changes nothing", async () => {
    const res = await addTag(req("/api/admin/members/tags", "POST", { userId: TARGET_USER, tag: "made-up-tag" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "unknown_tag" });
    expect(m.calls.some((c) => c.op === "upsert" || c.op === "insert")).toBe(false);
    expect(m.forgetAll).not.toHaveBeenCalled();
    // A tag already in use somewhere counts as on the list.
    m.rows.user_tags = [{ tag: "made-up-tag" }];
    const allowed = await addTag(req("/api/admin/members/tags", "POST", { userId: TARGET_USER, tag: "made-up-tag" }));
    expect(allowed.status).toBe(200);
  });

  it("#574 a one-letter search waits for a second letter and never reaches the database", async () => {
    const res = await search(req("/api/admin/members", "POST", { query: " a " }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ members: [], total: 0, more: 0, moreIsFloor: false });
    expect(m.calls).toEqual([]);
  });

  it("#574 a search that matches many people looks the rest up in small pieces", async () => {
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    m.rows.profiles = Array.from({ length: 150 }, (_, n) => ({ id: id(n + 1000), email: `person${n}@example.test`, role: "user" }));
    m.rows.member_people = [];
    const res = await search(req("/api/admin/members", "POST", { query: "person" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.members).toHaveLength(25);
    expect(body.total).toBe(150);
    expect(body.more).toBe(125);
    const lists = m.calls.filter((c) => c.op === "in").map((c) => (c.value as [string, string[]])[1]);
    expect(lists.length).toBeGreaterThan(0);
    expect(Math.max(...lists.map((list) => list.length))).toBeLessThanOrEqual(60);
    // Every matched account is still asked about once per lookup: nothing is dropped by the split.
    const accountLookups = m.calls.filter(
      (c) => c.table === "chat_accounts" && c.op === "in" && (c.value as [string])[0] === "longboard_user_id",
    );
    expect(accountLookups.flatMap((c) => (c.value as [string, string[]])[1])).toHaveLength(150);
  });

  it("#574 a member who signs in through ShortScout shows their real level and rooms", async () => {
    const ACCOUNT = "00000000-0000-4000-8000-000000000574";
    m.rows.profiles = [];
    m.rows.member_people = [];
    m.rows.member_entitlements = [];
    m.rows.user_tags = [];
    m.rows.chat_accounts = [{ id: ACCOUNT, longboard_user_id: null, created_at: "2026-10-01T00:00:00Z" }];
    m.rows.longboard_chat_members = [{ id: "m1", user_id: ACCOUNT, display_name: "Sam Short", created_at: "2026-10-01T00:00:00Z" }];
    const copy = (value: unknown) =>
      m.rpc.mockImplementation((name: string) =>
        Promise.resolve(name === "chat_member_manager_shortscout" ? value : { data: [], error: null }),
      );
    copy({ data: { mode: "ready", decision: "allow", level: "mastermind", binding: { subject: "s1", bridged: false } }, error: null });
    const res = await detail(req("/api/admin/members/detail", "POST", { memberKey: `ca:${ACCOUNT}` }));
    const { member } = await res.json();
    expect(res.status).toBe(200);
    expect(member.shortscout.status).toBe("mastermind");
    const slugs = member.roomGroups.flatMap((g: { rooms: { slug: string }[] }) => g.rooms.map((r) => r.slug));
    expect(slugs).toContain("shortscout");
    expect(member.canEditTags).toBe(false);
    expect(member.canGrantAccess).toBe(false);
    expect(m.rpc).toHaveBeenCalledWith("chat_member_manager_shortscout", { p_account: ACCOUNT });
    // Never the chat's own reader: with nobody signed in as that account it answers "invalid".
    expect(m.rpc.mock.calls.some(([name]) => name === "begin_chat_shortscout_renewal")).toBe(false);

    // No current answer in the nightly copy, or the lookup failing: "can't tell", never "None".
    copy({ data: { mode: "unavailable", binding: { subject: "s1", bridged: false } }, error: null });
    const overdue = await (await detail(req("/api/admin/members/detail", "POST", { memberKey: `ca:${ACCOUNT}` }))).json();
    expect(overdue.member.shortscout.status).toBe("unknown");
    copy({ data: null, error: { message: "boom" } });
    const failed = await (await detail(req("/api/admin/members/detail", "POST", { memberKey: `ca:${ACCOUNT}` }))).json();
    expect(failed.member.shortscout.status).toBe("unknown");
    // A member ShortScout has said no to reads as "None".
    copy({ data: { mode: "ready", decision: "deny", level: null, binding: { subject: "s1", bridged: false } }, error: null });
    const denied = await (await detail(req("/api/admin/members/detail", "POST", { memberKey: `ca:${ACCOUNT}` }))).json();
    expect(denied.member.shortscout.status).toBe("none");
  });
});
