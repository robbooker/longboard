import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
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
    const filters: { op: string; col: string; val: unknown }[] = [];
    const filtered = () => {
      const base = (m.rows[table] ?? []) as Record<string, unknown>[];
      return base.filter((row) =>
        filters.every((f) => {
          if (!(f.col in row)) return true;
          const v = row[f.col];
          if (f.op === "eq") return v === f.val;
          if (f.op === "in") return Array.isArray(f.val) && f.val.includes(v);
          if (f.op === "is") return v === f.val;
          return true;
        }),
      );
    };
    const result = () => Promise.resolve({ data: filtered(), error: null });
    for (const name of ["select", "order", "limit", "ilike", "in", "eq", "is"]) {
      chain[name] = (...args: unknown[]) => {
        m.calls.push({ table, op: name, value: args });
        if (name === "eq" || name === "in" || name === "is") {
          filters.push({ op: name, col: args[0] as string, val: args[1] });
        }
        return chain;
      };
    }
    chain.insert = (value: unknown) => (m.calls.push({ table, op: "insert", value }), chain);
    chain.update = (value: unknown) => (m.calls.push({ table, op: "update", value }), chain);
    chain.delete = () => (m.calls.push({ table, op: "delete" }), chain);
    chain.upsert = (value: unknown) => (
      m.calls.push({ table, op: "upsert", value }),
      (m.rows[table] = Array.isArray(value)
        ? value
        : [{ id: "00000000-0000-4000-8000-0000000000aa", ...(value as object) }]),
      chain
    );
    chain.maybeSingle = () => Promise.resolve({ data: filtered()[0] ?? null, error: null });
    chain.single = () => Promise.resolve({ data: filtered()[0] ?? { id: "new" }, error: null });
    chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => result().then(resolve, reject);
    return chain;
  };
  return {
    createChatAdminClient: () => ({ from: query, rpc: m.rpc }),
    requestOriginAllowed: (r: Request) =>
      !r.headers.get("origin") || r.headers.get("origin") === "https://chat.robbooker.com",
  };
});

import { POST as changeProduct } from "@/app/api/admin/members/products/route";
import { GET, POST as search } from "@/app/api/admin/members/route";
import { POST as detail } from "@/app/api/admin/members/detail/route";
import { PATCH, POST as grantEntitlement } from "@/app/api/admin/members/entitlements/route";
import { DELETE as removeTag, POST as addTag } from "@/app/api/admin/members/tags/route";
import { POST as bulkTag } from "@/app/api/admin/members/bulk-tag/route";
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
    const bulkRes = await bulkTag(req("/api/admin/members/bulk-tag", "POST", { tag: "boardroom-cohort-1", emails: ["buyer@example.test"] }));
    expect(bulkRes.status).toBe(status);
    expect(await bulkRes.json()).toEqual({ error: result.error });
    expect((await grantEntitlement(req("/api/admin/members/entitlements", "POST", { email: "a@example.test", key: "gainers" }))).status).toBe(status);
    expect((await PATCH(req("/api/admin/members/entitlements", "PATCH", { action: "revoke", id: "00000000-0000-4000-8000-000000000009" }))).status).toBe(status);
    expect(m.calls).toEqual([]);
  });

  it("refuses another site's POST", async () => {
    expect((await search(req("/api/admin/members", "POST", { query: "buyer" }, "https://evil.example"))).status).toBe(403);
    expect((await grantEntitlement(req("/api/admin/members/entitlements", "POST", { email: "a@example.test", key: "gainers" }, "https://evil.example"))).status).toBe(403);
    expect((await addTag(req("/api/admin/members/tags", "POST", { userId: TARGET_USER, tag: "boardroom-cohort-1" }, "https://evil.example"))).status).toBe(403);
    expect((await bulkTag(req("/api/admin/members/bulk-tag", "POST", { tag: "boardroom-cohort-1", emails: ["buyer@example.test"] }, "https://evil.example"))).status).toBe(403);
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

describe("#577 bulk-tag route and old-route removal", () => {
  it("refuses unknown tags, empty email lists, and more than 200 emails", async () => {
    const unknown = await bulkTag(
      req("/api/admin/members/bulk-tag", "POST", { tag: "made-up-tag", emails: ["buyer@example.test"] }),
    );
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({ error: "unknown_tag" });

    const blankOnly = await bulkTag(
      req("/api/admin/members/bulk-tag", "POST", { tag: "boardroom-cohort-1", emails: ["  ", ""] }),
    );
    expect(blankOnly.status).toBe(400);
    expect(await blankOnly.json()).toEqual({ error: "invalid_request" });

    const tooManyEmails = Array.from({ length: 201 }, (_, i) => `person${i}@example.test`);
    const tooMany = await bulkTag(
      req("/api/admin/members/bulk-tag", "POST", { tag: "boardroom-cohort-1", emails: tooManyEmails }),
    );
    expect(tooMany.status).toBe(400);
    expect(await tooMany.json()).toEqual({ error: "too_many_emails" });
    expect(m.calls.some((c) => c.op === "upsert" || c.op === "insert")).toBe(false);
    expect(m.forgetUser).not.toHaveBeenCalled();
    expect(m.forgetAll).not.toHaveBeenCalled();
  });

  it("handles a mixed list: adds new people, skips already-tagged and bots, returns notFound, logs once per added person", async () => {
    const u1 = "00000000-0000-4000-8000-000000000101";
    const u2 = "00000000-0000-4000-8000-000000000102";
    const uHad = "00000000-0000-4000-8000-000000000103";
    const uBot = "00000000-0000-4000-8000-000000000104";

    m.rows.profiles = [
      { id: u1, email: "one@example.test", role: "user" },
      { id: u2, email: "two@example.test", role: "user" },
      { id: uHad, email: "had@example.test", role: "user" },
      { id: uBot, email: "bot@example.test", role: "user" },
    ];
    m.rows.chat_bot_accounts = [{ account_id: uBot }];
    m.rows.user_tags = [{ user_id: uHad, tag: "boardroom-cohort-2" }];

    const res = await bulkTag(
      req("/api/admin/members/bulk-tag", "POST", {
        tag: "boardroom-cohort-2",
        emails: [
          "  ONE@example.test ",
          "one@example.test",
          "",
          "two@example.test",
          "had@example.test",
          "bot@example.test",
          "missing@example.test",
        ],
      }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      tag: "boardroom-cohort-2",
      added: 2,
      alreadyHad: 1,
      notFound: ["missing@example.test"],
      notAllowed: 1,
    });

    expect(m.forgetUser).toHaveBeenCalledTimes(2);
    expect(m.forgetUser).toHaveBeenCalledWith(u1);
    expect(m.forgetUser).toHaveBeenCalledWith(u2);
    expect(m.forgetAll).toHaveBeenCalledTimes(1);

    const logInserts = m.calls.filter((c) => c.table === "chat_member_manager_log" && c.op === "insert");
    expect(logInserts).toHaveLength(2);
    expect(logInserts.map((c) => (c.value as { target_user_id: string }).target_user_id).sort()).toEqual([u1, u2].sort());
    for (const entry of logInserts) {
      expect(entry.value).toEqual(
        expect.objectContaining({
          actor_user_id: manager.user.id,
          action: "tag_add",
          subject: "boardroom-cohort-2",
          note: "Added in bulk",
        }),
      );
    }
  });

  it("chunks profile and existing-tag .in() lookups at 60", async () => {
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const count = 130;
    m.rows.profiles = Array.from({ length: count }, (_, i) => ({
      id: id(i + 2000),
      email: `bulk${i}@example.test`,
      role: "user",
    }));
    m.rows.user_tags = [];
    m.rows.chat_bot_accounts = [];

    const emails = Array.from({ length: count }, (_, i) => `bulk${i}@example.test`);
    const res = await bulkTag(
      req("/api/admin/members/bulk-tag", "POST", { tag: "boardroom-cohort-1", emails }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      tag: "boardroom-cohort-1",
      added: count,
      alreadyHad: 0,
      notFound: [],
      notAllowed: 0,
    });

    const inLists = m.calls.filter((c) => c.op === "in").map((c) => (c.value as [string, string[]])[1]);
    expect(inLists.length).toBeGreaterThan(0);
    expect(Math.max(...inLists.map((l) => l.length))).toBeLessThanOrEqual(60);

    const profileChunks = m.calls
      .filter((c) => c.table === "profiles" && c.op === "in" && (c.value as [string])[0] === "email")
      .map((c) => (c.value as [string, string[]])[1].length);
    expect(profileChunks).toEqual([60, 60, 10]);

    const tagChunks = m.calls
      .filter((c) => c.table === "user_tags" && c.op === "in" && (c.value as [string])[0] === "user_id")
      .map((c) => (c.value as [string, string[]])[1].length);
    expect(tagChunks).toEqual([60, 60, 10]);
  });

  it("proves the three old user-tag routes are deleted and AdminClient no longer writes tags", () => {
    const root = process.cwd();
    const deletedRoutes = [
      "app/api/admin/users/[id]/tags/route.ts",
      "app/api/admin/users/[id]/tags/[tag]/route.ts",
      "app/api/admin/users/bulk-tag/route.ts",
    ];
    for (const rel of deletedRoutes) {
      expect(existsSync(path.join(root, rel))).toBe(false);
    }

    const adminClient = readFileSync(path.join(root, "app/admin/AdminClient.tsx"), "utf8");
    expect(adminClient).not.toMatch(/\/api\/admin\/users\/.*\/tags/);
    expect(adminClient).not.toContain("/api/admin/users/bulk-tag");
    expect(adminClient).not.toContain("/api/admin/members/tags");
    expect(adminClient).not.toContain("/api/admin/members/bulk-tag");
    expect(adminClient).not.toContain("TagsManageModal");
    expect(adminClient).not.toContain("BulkTagModal");
    expect(adminClient).not.toContain("BULK TAG");
    expect(adminClient).toContain("Tags are changed in");
    expect(adminClient).toContain('href="/admin/members"');
  });
});

describe("#583 ShortScout sign-in search and ShortScout user ID on cards", () => {
  const SS_ACCOUNT = "00000000-0000-4000-8000-000000000583";
  const SS_SUBJECT = "55555555-5555-4555-8555-555555555583";
  const BOT_ACCOUNT = "00000000-0000-4000-8000-000000000599";
  const BOT_SUBJECT = "55555555-5555-4555-8555-555555555599";
  const LINKED_LB = "00000000-0000-4000-8000-000000000584";
  const LINKED_SOURCE = "00000000-0000-4000-8000-000000000585";
  const LINKED_SUBJECT = "55555555-5555-4555-8555-555555555584";

  beforeEach(() => {
    m.rows.profiles = [{ id: LINKED_LB, email: "evan@example.test", role: "user", created_at: "2026-10-01T00:00:00Z" }];
    m.rows.member_people = [];
    m.rows.member_entitlements = [];
    m.rows.user_tags = [];
    m.rows.chat_accounts = [
      { id: SS_ACCOUNT, longboard_user_id: null, created_at: "2026-10-15T19:30:00Z" },
      { id: BOT_ACCOUNT, longboard_user_id: null, created_at: "2026-10-01T00:00:00Z" },
      { id: LINKED_LB, longboard_user_id: LINKED_LB, created_at: "2026-10-01T00:00:00Z" },
      { id: LINKED_SOURCE, longboard_user_id: null, created_at: "2026-09-15T00:00:00Z" },
    ];
    m.rows.longboard_chat_members = [
      { id: "m-ss", user_id: SS_ACCOUNT, display_name: "River Pine", created_at: "2026-10-15T19:31:00Z", merged_into: null },
      { id: "m-bot", user_id: BOT_ACCOUNT, display_name: "River Bot", created_at: "2026-10-01T00:00:00Z", merged_into: null },
      { id: "m-lb", user_id: LINKED_LB, display_name: "Evan Linked", created_at: "2026-10-01T00:00:00Z", merged_into: null },
    ];
    m.rows.chat_provider_identities = [
      { provider: "shortscout", subject: SS_SUBJECT, account_id: SS_ACCOUNT, membership_level: "mastermind" },
      { provider: "shortscout", subject: BOT_SUBJECT, account_id: BOT_ACCOUNT, membership_level: "mastermind" },
      { provider: "shortscout", subject: LINKED_SUBJECT, account_id: LINKED_SOURCE, membership_level: "mastermind" },
    ];
    m.rows.chat_shortscout_membership_links = [
      { lb_account_id: LINKED_LB, source_account_id: LINKED_SOURCE, subject: LINKED_SUBJECT, revoked_at: null },
    ];
    m.rows.chat_bot_accounts = [{ account_id: BOT_ACCOUNT }];
  });

  it("finds a ShortScout sign-in member by chat name, excludes bots, and returns no email value", async () => {
    const res = await search(req("/api/admin/members", "POST", { query: "River" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.members).toHaveLength(1);
    expect(body.members[0]).toEqual({
      memberKey: `ca:${SS_ACCOUNT}`,
      name: null,
      email: null,
      displayName: "River Pine",
      signInMethods: [{ id: "shortscout", label: "ShortScout" }],
      hasChatProfile: true,
      isBot: false,
    });
  });

  it("finds a ShortScout sign-in member by full ShortScout user ID, never returns bots, and rejects partial IDs under 8 chars", async () => {
    const byFull = await search(req("/api/admin/members", "POST", { query: SS_SUBJECT.toUpperCase() }));
    const byFullBody = await byFull.json();
    expect(byFull.status).toBe(200);
    expect(byFullBody.members).toHaveLength(1);
    expect(byFullBody.members[0].memberKey).toBe(`ca:${SS_ACCOUNT}`);
    expect(byFullBody.members[0].email).toBeNull();
    expect(byFullBody.members[0].displayName).toBe("River Pine");

    // A bot account is never returned even when searched by its exact ShortScout user ID.
    const byBotId = await search(req("/api/admin/members", "POST", { query: BOT_SUBJECT }));
    const byBotBody = await byBotId.json();
    expect(byBotId.status).toBe(200);
    expect(byBotBody.members).toEqual([]);

    // Partial ID under 8 characters does not match and never queries identities by subject.
    m.calls = [];
    const partial = await search(req("/api/admin/members", "POST", { query: "5555555" }));
    const partialBody = await partial.json();
    expect(partial.status).toBe(200);
    expect(partialBody.members).toEqual([]);
    expect(m.calls.some((c) => c.table === "chat_provider_identities" && c.op === "eq" && (c.value as unknown[])[0] === "subject")).toBe(false);
  });

  it("finds a bridged Rob Booker account once by its connected ShortScout user ID", async () => {
    const res = await search(req("/api/admin/members", "POST", { query: LINKED_SUBJECT }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.members).toHaveLength(1);
    expect(body.members[0].memberKey).toBe(`lb:${LINKED_LB}`);
    expect(body.members[0].email).toBe("evan@example.test");
    expect(body.members[0].signInMethods.map((s: { id: string }) => s.id)).toEqual(["longboard", "shortscout"]);
  });

  it("refuses non-managers with 403 on ShortScout search and detail", async () => {
    m.auth.mockResolvedValue({ ok: false, status: 403, error: "member_manager_only" });
    expect((await search(req("/api/admin/members", "POST", { query: SS_SUBJECT }))).status).toBe(403);
    expect((await search(req("/api/admin/members", "POST", { query: "River" }))).status).toBe(403);
    expect((await detail(req("/api/admin/members/detail", "POST", { memberKey: `ca:${SS_ACCOUNT}` }))).status).toBe(403);
  });

  it("returns ShortScout user ID, plain level, first signed in, no email value, and no History writes on detail", async () => {
    const mockCopy = (value: unknown) =>
      m.rpc.mockImplementation((name: string) =>
        Promise.resolve(name === "chat_member_manager_shortscout" ? value : { data: [], error: null }),
      );

    mockCopy({
      data: { mode: "ready", decision: "allow", level: "mastermind", binding: { subject: SS_SUBJECT, bridged: false } },
      error: null,
    });
    const res = await detail(req("/api/admin/members/detail", "POST", { memberKey: `ca:${SS_ACCOUNT}` }));
    const { member } = await res.json();
    expect(res.status).toBe(200);
    expect(member.email).toBeNull();
    expect(member.displayName).toBe("River Pine");
    expect(member.joinedAt).toBe("2026-10-15T19:30:00Z");
    expect(member.canEditTags).toBe(false);
    expect(member.canGrantAccess).toBe(false);
    expect(member.welcome).toBeNull();
    expect(member.shortscout).toEqual({
      status: "mastermind",
      label: "Mastermind",
      note: "Managed on the ShortScout site.",
      userId: SS_SUBJECT,
      signInOnly: true,
    });
    expect(m.calls.some((c) => c.table === "chat_member_manager_log" && c.op === "insert")).toBe(false);

    // Other paid membership level
    mockCopy({
      data: { mode: "ready", decision: "allow", level: "monthly", binding: { subject: SS_SUBJECT, bridged: false } },
      error: null,
    });
    const paid = await (await detail(req("/api/admin/members/detail", "POST", { memberKey: `ca:${SS_ACCOUNT}` }))).json();
    expect(paid.member.shortscout.label).toBe("Other paid membership");
    expect(paid.member.shortscout.userId).toBe(SS_SUBJECT);

    // Overdue copy -> "Can't tell right now", still exposes userId
    mockCopy({
      data: { mode: "unavailable", binding: { subject: SS_SUBJECT, bridged: false } },
      error: null,
    });
    const unknown = await (await detail(req("/api/admin/members/detail", "POST", { memberKey: `ca:${SS_ACCOUNT}` }))).json();
    expect(unknown.member.shortscout.label).toBe("Can't tell right now");
    expect(unknown.member.shortscout.userId).toBe(SS_SUBJECT);

    // Connected Rob Booker account (bridged) also returns shortscout.userId with signInOnly: false
    mockCopy({
      data: { mode: "ready", decision: "allow", level: "mastermind", binding: { subject: LINKED_SUBJECT, bridged: true } },
      error: null,
    });
    const linked = await (await detail(req("/api/admin/members/detail", "POST", { memberKey: `lb:${LINKED_LB}` }))).json();
    expect(linked.member.shortscout).toEqual({
      status: "mastermind",
      label: "Mastermind, connected",
      note: "Managed on the ShortScout site.",
      userId: LINKED_SUBJECT,
      signInOnly: false,
    });
  });
});

describe("directory products", () => {
  const path = "/api/admin/members/products";
  const body = { email: " BUYER@example.test ", product: "ss-mastermind", action: "add" };
  it("checks origin, manager, product and bot before changing anything", async () => {
    expect((await changeProduct(req(path, "POST", body, "https://evil.example"))).status).toBe(403);
    m.auth.mockResolvedValueOnce({ ok: false, status: 403, error: "member_manager_only" });
    expect((await changeProduct(req(path, "POST", body))).status).toBe(403);
    expect((await changeProduct(req(path, "POST", { ...body, product: "club-room" }))).status).toBe(400);
    m.rows.chat_bot_accounts = [{ account_id: TARGET_USER }];
    expect((await changeProduct(req(path, "POST", body))).status).toBe(403);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it.each(["add", "remove"])("uses only the audited tag writer for %s", async action => {
    m.rpc.mockResolvedValue({ data: PERSON_ID, error: null });
    for (const product of ["ss-mastermind", "longboard-boardroom"]) {
      expect((await changeProduct(req(path, "POST", { ...body, product, action }))).status).toBe(200);
      expect(m.rpc).toHaveBeenCalledWith("member_set_product", {
        p_actor: manager.user.id, p_actor_email: manager.user.email, p_email: "buyer@example.test",
        p_product: product, p_add: action === "add",
      });
    }
    expect(m.calls.some(call => call.table === "member_entitlements" || call.table === "user_tags")).toBe(false);
  });
  it("filters before pagination even without text and refuses unknown products", async () => {
    const list = (product: string) => search(req("/api/admin/members", "POST", { product, offset: 25 }));
    expect((await list("constructor")).status).toBe(400);
    m.rpc.mockResolvedValue({ data: [{ id: PERSON_ID, total: 27, name: "Buyer" }], error: null });
    expect(await (await list("longboard-boardroom")).json()).toMatchObject({ members: [{ memberKey: `mp:${PERSON_ID}` }], more: 1 });
    expect(m.rpc).toHaveBeenCalledWith("member_search_product", { p_product: "longboard-boardroom", p_offset: 25, p_query: "" });
  });
  it("shows all products separately from access", async () => {
    m.rows.member_directory_products = [{ person_id: PERSON_ID, product_key: "ss-mastermind", tagged: true },
      { person_id: PERSON_ID, product_key: "ic", tagged: false }];
    const { member } = await (await detail(req("/api/admin/members/detail", "POST", { memberKey: `mp:${PERSON_ID}` }))).json();
    expect(member.products.map((p: { label: string }) => p.label)).toEqual(["SS Mastermind", "IC Short Sellers"]);
    expect(member.access.map((e: { key: string }) => e.key)).toEqual(["gainers"]);
  });
});

it("offers neither an email sign-in nor a welcome for a directory-only address", async () => {
  m.rows.profiles = [];
  m.rows.member_entitlements = [];
  m.rows.member_people = [{ id: PERSON_ID, email: "label@example.test", directory_created: true, chat_account_id: null }];
  const { member } = await (await detail(req("/api/admin/members/detail", "POST", { memberKey: `mp:${PERSON_ID}` }))).json();
  expect(member.welcome).toBeNull();
  expect(member.signInMethods).toEqual([]);
  expect(member.access).toEqual([]);
});
