import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  createChatAdminClient: vi.fn(),
  managerRow: null as { user_id: string } | null,
  managerError: null as { message: string } | null,
  managerQueryCalls: [] as { table: string; column: string; value: unknown }[],
}));

vi.mock("@/lib/auth", () => ({
  getCurrentUser: m.getCurrentUser,
}));

vi.mock("@/lib/chatAdmin", () => ({
  createChatAdminClient: m.createChatAdminClient,
}));

import { requireMemberManager } from "@/lib/memberManagerAuth";
import { buildChatEntitlements } from "@/lib/chatAuth";
import { escapeLike, matchMemberSearch, parseMemberKey } from "@/lib/members/admin";
import {
  accessLabel,
  accessSourceLabel,
  accessStateLabel,
  historyActionLabel,
  productLabel,
  roomsBySidebarGroup,
  shortScoutSignInLevelLabel,
  shortScoutStatusLabel,
  signInMethodLabel,
} from "@/lib/members/labels";

const adminUser = { id: "00000000-0000-4000-8000-000000000001", email: "liz@example.test", role: "admin" as const };
const memberUser = { id: "00000000-0000-4000-8000-000000000002", email: "bob@example.test", role: "user" as const };

function fakeDb() {
  return {
    from: (table: string) => ({
      select: () => ({
        eq: (column: string, value: unknown) => {
          m.managerQueryCalls.push({ table, column, value });
          return {
            maybeSingle: () => Promise.resolve({ data: m.managerRow, error: m.managerError }),
          };
        },
      }),
    }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.managerRow = null;
  m.managerError = null;
  m.managerQueryCalls = [];
  m.createChatAdminClient.mockReturnValue(fakeDb());
});

describe("requireMemberManager", () => {
  const req = () => new NextRequest("https://chat.example.test/api/admin/members");

  it("refuses signed-out callers with 401 unauthenticated", async () => {
    m.getCurrentUser.mockResolvedValue({ ok: false, status: 401, error: "unauthenticated" });
    expect(await requireMemberManager(req())).toEqual({ ok: false, status: 401, error: "unauthenticated" });
    expect(m.managerQueryCalls).toEqual([]);
  });

  it("refuses callers without a profile with 403 member_manager_only", async () => {
    m.getCurrentUser.mockResolvedValue({ ok: false, status: 403, error: "no_profile" });
    expect(await requireMemberManager(req())).toEqual({ ok: false, status: 403, error: "member_manager_only" });
    expect(m.managerQueryCalls).toEqual([]);
  });

  it("refuses non-admin users even if a manager row exists", async () => {
    m.getCurrentUser.mockResolvedValue({ ok: true, user: memberUser });
    m.managerRow = { user_id: memberUser.id };
    expect(await requireMemberManager(req())).toEqual({ ok: false, status: 403, error: "member_manager_only" });
    expect(m.managerQueryCalls).toEqual([]);
  });

  it("refuses an admin who is NOT in chat_member_managers", async () => {
    m.getCurrentUser.mockResolvedValue({ ok: true, user: adminUser });
    m.managerRow = null;
    expect(await requireMemberManager(req())).toEqual({ ok: false, status: 403, error: "member_manager_only" });
    expect(m.managerQueryCalls).toEqual([{ table: "chat_member_managers", column: "user_id", value: adminUser.id }]);
  });

  it("allows an admin who IS in chat_member_managers", async () => {
    m.getCurrentUser.mockResolvedValue({ ok: true, user: adminUser });
    m.managerRow = { user_id: adminUser.id };
    expect(await requireMemberManager(req())).toEqual({ ok: true, user: adminUser });
  });

  it("fails closed with 503 when service client is missing or lookup errors", async () => {
    m.getCurrentUser.mockResolvedValue({ ok: true, user: adminUser });
    m.createChatAdminClient.mockReturnValueOnce(null);
    expect(await requireMemberManager(req())).toEqual({ ok: false, status: 503, error: "server_not_configured" });

    m.managerError = { message: "connection lost" };
    expect(await requireMemberManager(req())).toEqual({ ok: false, status: 503, error: "member_manager_check_failed" });
  });
});

describe("search matcher and key parser", () => {
  it("matches email, account name, and chat display name case-insensitively and partially", () => {
    const person = { email: "jane.doe@example.test", name: "Jane Doe", displayName: "TraderJane" };
    expect(matchMemberSearch(person, "")).toEqual({ matched: false, score: 0 });
    expect(matchMemberSearch(person, "   ")).toEqual({ matched: false, score: 0 });
    expect(matchMemberSearch(person, "jane.doe@example.test")).toEqual({ matched: true, score: 3 });
    expect(matchMemberSearch(person, "JANE DOE")).toEqual({ matched: true, score: 3 });
    expect(matchMemberSearch(person, "trader")).toEqual({ matched: true, score: 2 });
    expect(matchMemberSearch(person, "doe@")).toEqual({ matched: true, score: 1 });
    expect(matchMemberSearch(person, "rJane")).toEqual({ matched: true, score: 1 });
    expect(matchMemberSearch(person, "nomatch")).toEqual({ matched: false, score: 0 });
  });

  it("matches exact full ShortScout user ID case-insensitively and rejects partial IDs", () => {
    const ssId = "55555555-5555-4555-8555-555555555598";
    const ssOnly = { email: null, name: null, displayName: "River Pine", shortScoutUserId: ssId };
    expect(matchMemberSearch(ssOnly, ssId)).toEqual({ matched: true, score: 3 });
    expect(matchMemberSearch(ssOnly, ssId.toUpperCase())).toEqual({ matched: true, score: 3 });
    expect(matchMemberSearch(ssOnly, "5555555")).toEqual({ matched: false, score: 0 });
    expect(matchMemberSearch(ssOnly, "55555555-5555")).toEqual({ matched: false, score: 0 });
    expect(matchMemberSearch(ssOnly, "river")).toEqual({ matched: true, score: 2 });
  });

  it("escapes LIKE wildcards literally", () => {
    expect(escapeLike("100%_test\\name")).toBe("100\\%\\_test\\\\name");
  });

  it("validates opaque memberKey values and refuses emails or malformed strings", () => {
    const uuid = "00000000-0000-4000-8000-000000000042";
    expect(parseMemberKey(`lb:${uuid}`)).toEqual({ kind: "lb", id: uuid });
    expect(parseMemberKey(`mp:${uuid}`)).toEqual({ kind: "mp", id: uuid });
    expect(parseMemberKey(`ca:${uuid}`)).toEqual({ kind: "ca", id: uuid });
    expect(parseMemberKey("jane@example.test")).toBeNull();
    expect(parseMemberKey("xx:" + uuid)).toBeNull();
    expect(parseMemberKey("lb:not-a-uuid")).toBeNull();
  });
});

describe("plain-words labels", () => {
  it("maps every access key to plain member-facing names", () => {
    expect(accessLabel("club-room")).toBe("Booker Stock Club room");
    expect(accessLabel("gainers")).toBe("Gainers");
    expect(accessLabel("reader")).toBe("Reader");
    expect(accessLabel("rockwell")).toBe("Rockwell Team");
    expect(accessLabel("ic")).toBe("IC Short Sellers");
    expect(accessLabel("public-webinar")).toBe("Public Webinar");
    expect(accessLabel("future-pass")).toBe("Future Pass");
  });

  it("maps sources and states without developer or vendor jargon", () => {
    expect(accessSourceLabel("stripe")).toBe("Bought");
    expect(accessSourceLabel("admin")).toBe("Given by hand");
    expect(accessSourceLabel("public-door")).toBe("Signed up at the webinar door");

    expect(accessStateLabel({ active: true, revoked_at: null })).toBe("Active");
    expect(accessStateLabel({ active: false, revoked_at: null })).toBe("Ended");
    expect(accessStateLabel({ active: false, revoked_at: "2026-11-30T00:00:00Z", revoked_by: "admin", revoked_reason: "admin" }))
      .toBe("Removed by support");
    expect(accessStateLabel({ active: false, revoked_at: "2026-11-30T00:00:00Z", revoked_by: "stripe", revoked_reason: "subscription_canceled" }))
      .toBe("Removed (subscription canceled)");
    expect(accessStateLabel({ active: false, revoked_at: "2026-11-30T00:00:00Z", revoked_by: "stripe", revoked_reason: "refunded" }))
      .toBe("Removed (refunded)");

    for (const label of [
      accessSourceLabel("stripe"),
      accessStateLabel({ active: false, revoked_at: "2026-11-30T00:00:00Z", revoked_by: "stripe", revoked_reason: "subscription_canceled" }),
    ]) {
      expect(label.toLowerCase()).not.toContain("stripe");
      expect(label.toLowerCase()).not.toContain("revoke");
      expect(label.toLowerCase()).not.toContain("entitlement");
    }
  });

  it("formats products, ShortScout status, sign-in methods, and history lines in plain words", () => {
    expect(productLabel("booker-stock-club")).toBe("Booker Stock Club");
    expect(productLabel(null)).toBe("Other purchase");
    expect(shortScoutStatusLabel("mastermind")).toBe("Mastermind, connected");
    expect(shortScoutStatusLabel("paid")).toBe("Other paid membership, connected");
    expect(shortScoutStatusLabel("none")).toBe(
      "Not connected. The member can connect it from the chat menu, or you can give SS Mastermind rooms by hand above.",
    );
    expect(shortScoutStatusLabel("not_linked")).toBe(
      "Not connected. The member can connect it from the chat menu, or you can give SS Mastermind rooms by hand above.",
    );
    expect(shortScoutStatusLabel("unknown")).toBe("Can’t tell right now");
    expect(shortScoutSignInLevelLabel("mastermind")).toBe("Mastermind");
    expect(shortScoutSignInLevelLabel("paid")).toBe("Other paid membership");
    expect(shortScoutSignInLevelLabel("unknown")).toBe("Can't tell right now");
    expect(shortScoutSignInLevelLabel("none")).toBe("No active membership");
    expect(accessLabel("ss-mastermind")).toBe("SS Mastermind rooms");
    expect(historyActionLabel("access_grant", "ss-mastermind")).toBe("Gave SS Mastermind rooms access");
    expect(historyActionLabel("access_remove", "ss-mastermind")).toBe("Removed SS Mastermind rooms access");
    expect(signInMethodLabel("longboard")).toBe("Rob Booker account");
    expect(signInMethodLabel("shortscout")).toBe("ShortScout");
    expect(signInMethodLabel("email_link")).toBe("Email link");
    expect(historyActionLabel("tag_add", "boardroom-cohort-1")).toBe("Added tag boardroom-cohort-1");
    expect(historyActionLabel("tag_remove", "boardroom-cohort-1")).toBe("Removed tag boardroom-cohort-1");
    expect(historyActionLabel("access_grant", "rockwell")).toBe("Gave Rockwell Team access");
    expect(historyActionLabel("access_remove", "gainers")).toBe("Removed Gainers access");
  });
});

describe("rooms list for each kind of account (shared buildChatEntitlements + allowedChatRooms + sidebarGroupsFor)", () => {
  const groupSlugs = (input: Parameters<typeof buildChatEntitlements>[0]) =>
    roomsBySidebarGroup(buildChatEntitlements(input)).map((g) => ({
      label: g.label,
      rooms: g.rooms.map((r) => r.slug),
    }));

  it("LB cohort member", () => {
    const groups = groupSlugs({ longboard: true, boardroom: true, role: "user" });
    expect(groups).toEqual([
      { label: "Updates", rooms: ["whats-new"] },
      { label: "LB Boardroom", rooms: ["main", "lb-announcements", "lb-recordings", "lb-review", "runner-watch"] },
      { label: "IC Short Sellers", rooms: ["ic-webinar"] },
      { label: "Booker Stock Club", rooms: ["club", "club-recordings"] },
      { label: "Rockwell Team", rooms: ["rockwell", "rockwell-announcements"] },
      { label: "The Options Guy", rooms: ["options-alerts"] },
      { label: "Gainers", rooms: ["gainers"] },
      { label: "Community", rooms: ["social", "developers"] },
      { label: "Free Area", rooms: ["public-webinar"] },
    ]);
  });

  it("Club buyer only", () => {
    const groups = groupSlugs({ longboard: false, boardroom: false, member: ["gainers", "club-room", "reader"] });
    expect(groups).toEqual([
      { label: "Booker Stock Club", rooms: ["club", "club-recordings"] },
      { label: "Gainers", rooms: ["gainers"] },
      { label: "Free Area", rooms: ["public-webinar"] },
    ]);
  });

  it("Rockwell by hand", () => {
    const groups = groupSlugs({ longboard: false, boardroom: false, member: ["rockwell"] });
    expect(groups).toEqual([
      { label: "Rockwell Team", rooms: ["rockwell", "rockwell-announcements"] },
      { label: "The Options Guy", rooms: ["options-alerts"] },
      { label: "Free Area", rooms: ["public-webinar"] },
    ]);
  });

  it("IC by hand", () => {
    const groups = groupSlugs({ longboard: false, boardroom: false, member: ["ic"] });
    expect(groups).toEqual([
      { label: "IC Short Sellers", rooms: ["ic-chat", "ic-webinar", "ic-announcements", "short-selling-news"] },
      { label: "Gainers", rooms: ["gainers", "sol-alerts"] },
      { label: "Free Area", rooms: ["public-webinar"] },
    ]);
  });

  it("ShortScout Mastermind", () => {
    const groups = groupSlugs({ longboard: false, boardroom: false, shortscoutLevel: "mastermind" });
    expect(groups).toEqual([
      { label: "Updates", rooms: ["whats-new"] },
      { label: "LB Boardroom", rooms: ["lb-review", "runner-watch"] },
      { label: "SS Mastermind", rooms: ["shortscout", "ai-insights", "short-selling-news", "ss-announcements", "ss-recordings"] },
      { label: "IC Short Sellers", rooms: ["ic-chat", "ic-webinar", "ic-announcements"] },
      { label: "Booker Stock Club", rooms: ["club", "club-recordings"] },
      { label: "Rockwell Team", rooms: ["rockwell", "rockwell-announcements"] },
      { label: "The Options Guy", rooms: ["options-alerts"] },
      { label: "Gainers", rooms: ["gainers", "sol-alerts"] },
      { label: "Community", rooms: ["social", "developers"] },
      { label: "Free Area", rooms: ["public-webinar"] },
    ]);
  });

  it("nobody (no memberships or active grants)", () => {
    expect(groupSlugs({ longboard: false, boardroom: false, shortscoutLevel: null, member: [] })).toEqual([]);
  });
});

it("distinguishes product labels from room access", () => {
  expect(productLabel("longboard-boardroom")).toBe("Longboard Boardroom");
  expect(productLabel("ss-mastermind")).toBe("SS Mastermind");
  expect(accessLabel("ss-mastermind")).toBe("SS Mastermind rooms");
});
