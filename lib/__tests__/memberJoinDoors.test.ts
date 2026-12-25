import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import {
  JOIN_DOORS,
  doorHasEntitlement,
  doorLandingPath,
  doorLongboardLoginHref,
  parseJoinDoor,
  parseJoinStage,
} from "@/lib/members/doors";
import { CODES_PER_HOUR, CODE_REQUESTS_IP_PER_HOUR, STATUS_CHECKOUT_IP_PER_HOUR, STATUS_IP_PER_HOUR, VERIFY_IP_PER_HOUR, buildJoinCodeEmail, openDoorIpHash } from "@/lib/members/join";

// #545: Rockwell Team email-code door, door isolation, stage flag and chooser ordering.
type CodeRow = { id: string; email: string; code_hash: string; attempts: number; expires_at: string; created_at: string; consumed_at: string | null };
type PersonRow = { email: string; name: string | null; entitlements: string[]; hasMember?: boolean };

function memoryJoinDb() {
  const people = new Map<string, PersonRow>();
  const longboard = new Set<string>();
  const codes: CodeRow[] = [];
  const sessions: { email: string; hash: string }[] = [];
  // The durable limiter's rows (member_open_door_code_requests): one per claimed slot.
  const slots: { door: string; ipHash: string; at: number }[] = [];

  const db = {
    async rpc(name: string, args: Record<string, unknown>) {
      if (name === "member_email_entitlements") {
        const person = people.get(String(args.p_email ?? "").toLowerCase());
        return { data: person?.entitlements ?? [], error: null };
      }
      if (name === "member_open_chat_session") {
        const email = String(args.p_email ?? "").toLowerCase();
        const person = people.get(email);
        if (!person) return { data: { status: "no_purchase" }, error: null };
        if (longboard.has(email)) return { data: { status: "longboard_account" }, error: null };
        if (!person.entitlements.length) return { data: { status: "no_access" }, error: null };
        sessions.push({ email, hash: String(args.p_session_hash ?? "") });
        return { data: { status: "ok", account: "acc-1", member: person.hasMember === true }, error: null };
      }
      if (name === "claim_open_door_code_slot") {
        // The same rules as the SQL function: global cap first, then the per-address cap, then insert.
        const door = String(args.p_door);
        const ipHash = String(args.p_ip_hash);
        if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(door) || !/^[0-9a-f]{64}$/.test(ipHash)) return { data: null, error: { message: "invalid" } };
        const since = Date.now() - Number(args.p_window_seconds) * 1000;
        const live = slots.filter((slot) => slot.door === door && slot.at > since);
        if (live.length >= Number(args.p_global_limit)) return { data: "global_rate_limited", error: null };
        if (live.filter((slot) => slot.ipHash === ipHash).length >= Number(args.p_ip_limit)) return { data: "ip_rate_limited", error: null };
        slots.push({ door, ipHash, at: Date.now() });
        return { data: "ok", error: null };
      }
      return { data: null, error: { message: `unexpected rpc ${name}` } };
    },
    from(table: string) {
      const filters: { op: string; col: string; val: unknown }[] = [];
      let limitN: number | null = null;
      let orderDesc = false;
      let patch: Record<string, unknown> | null = null;
      let insertRow: Record<string, unknown> | null = null;
      let removing = false;

      const matchCodes = () => {
        let rows = codes.filter((row) =>
          filters.every((f) => {
            const v = (row as Record<string, unknown>)[f.col];
            if (f.op === "eq") return v === f.val;
            if (f.op === "is") return v === f.val;
            if (f.op === "gt") return typeof v === "string" && typeof f.val === "string" && v > f.val;
            return true;
          }),
        );
        if (orderDesc) rows = [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at));
        if (limitN !== null) rows = rows.slice(0, limitN);
        return rows;
      };

      const run = () => {
        if (table === "profiles") {
          const f = filters.find((x) => x.col === "email");
          const wanted = String(f?.val ?? "").replace(/\\([%_\\])/g, "$1").toLowerCase();
          return { data: longboard.has(wanted) ? [{ id: "lb-1" }] : [], error: null };
        }
        if (table === "member_people") {
          const email = String(filters.find((x) => x.col === "email")?.val ?? "").toLowerCase();
          const person = people.get(email);
          return { data: person ? { email: person.email, name: person.name } : null, error: null };
        }
        if (table === "member_login_codes") {
          if (insertRow) {
            codes.push({
              id: String(insertRow.id),
              email: String(insertRow.email),
              code_hash: String(insertRow.code_hash),
              attempts: 0,
              expires_at: String(insertRow.expires_at),
              created_at: new Date().toISOString(),
              consumed_at: null,
            });
            return { data: null, error: null };
          }
          const rows = matchCodes();
          if (removing) {
            for (const row of rows) codes.splice(codes.indexOf(row), 1);
            return { data: null, error: null };
          }
          if (patch) {
            for (const row of rows) Object.assign(row, patch);
          }
          return { data: rows.map((r) => ({ ...r })), error: null };
        }
        return { data: null, error: { message: `unexpected table ${table}` } };
      };

      const chain = {
        select() { return chain; },
        eq(col: string, val: unknown) { filters.push({ op: "eq", col, val }); return chain; },
        ilike(col: string, val: unknown) { filters.push({ op: "ilike", col, val }); return chain; },
        is(col: string, val: unknown) { filters.push({ op: "is", col, val }); return chain; },
        gt(col: string, val: unknown) { filters.push({ op: "gt", col, val }); return chain; },
        order(_col: string, opts?: { ascending?: boolean }) { orderDesc = opts?.ascending === false; return chain; },
        limit(n: number) { limitN = n; return chain; },
        insert(row: Record<string, unknown>) { insertRow = row; return Promise.resolve(run()); },
        update(values: Record<string, unknown>) { patch = values; return chain; },
        delete() { removing = true; return chain; },
        maybeSingle() { return Promise.resolve(run()); },
        then<T>(resolve: (v: ReturnType<typeof run>) => T) { return Promise.resolve(run()).then(resolve); },
      };
      return chain;
    },
  };

  return { db, people, longboard, codes, sessions, slots };
}

const m = vi.hoisted(() => ({
  store: null as unknown as ReturnType<typeof memoryJoinDb>,
  chatUser: { ok: false, status: 401, error: "unauthenticated" } as Record<string, unknown>,
}));

vi.mock("@/lib/chatAdmin", () => ({
  createChatAdminClient: () => m.store.db,
  requestOriginAllowed: () => true,
}));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: async () => m.chatUser }));
vi.mock("@/lib/fonts/gainersFonts", () => ({ gainersHead: { variable: "h" }, gainersBody: { variable: "b" } }));
vi.mock("@/components/login/chatLoginFonts", () => ({ chatLoginFonts: "login-fonts" }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

import { GET as joinStatusRoute } from "@/app/api/members/join/status/route";
import { POST as joinCodeRoute } from "@/app/api/members/join/code/route";
import { POST as joinVerifyRoute } from "@/app/api/members/join/verify/route";
import JoinRockwellPage from "@/app/join/rockwell/page";
import ChatLogin from "@/app/chat/login/page";

const post = async (handler: (r: NextRequest) => Promise<Response>, path: string, payload: unknown, ip?: string) => {
  const response = await handler(
    new NextRequest(`https://chat.robbooker.com${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(ip ? { "x-forwarded-for": ip } : {}) },
      body: JSON.stringify(payload),
    }),
  );
  return { status: response.status, body: await response.json(), cookie: response.headers.get("set-cookie") };
};

const get = async (path: string, ip?: string) => {
  const response = await joinStatusRoute(new NextRequest(`https://chat.robbooker.com${path}`, ip ? { headers: { "x-forwarded-for": ip } } : undefined));
  return { status: response.status, body: await response.json() };
};

let outbox: { to: string[]; subject: string; text: string; html: string; tags?: { name: string; value: string }[] }[];
const realFetch = globalThis.fetch;

beforeEach(() => {
  m.store = memoryJoinDb();
  m.chatUser = { ok: false, status: 401, error: "unauthenticated" };
  outbox = [];
  process.env.RESEND_API_KEY = "re_test_synthetic";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "synthetic_service_role_never_real";
  process.env.MEMBERS_FROM_EMAIL = "Chat <noreply@example.test>";
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    outbox.push(JSON.parse(String(init?.body ?? "{}")));
    return new Response(JSON.stringify({ id: "email-1" }), { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("door registry and allow-lists (#545)", () => {
  it("defaults missing door to club and rejects any unknown or non-string door key", () => {
    expect(parseJoinDoor(undefined)).toBe("club");
    expect(parseJoinDoor(null)).toBe("club");
    expect(parseJoinDoor("club")).toBe("club");
    expect(parseJoinDoor("rockwell")).toBe("rockwell");
    for (const bad of ["", "admin", "ROCKWELL", "club ", 123, ["rockwell"], {}]) {
      expect(parseJoinDoor(bad)).toBeNull();
    }
  });

  it("keeps stage only for the single literal string '1' and drops stage=2 or repeated values", () => {
    expect(parseJoinStage("1")).toBe(true);
    for (const bad of ["2", "0", "true", "1 ", 1, true, ["1", "1"], ["1"], null, undefined]) {
      expect(parseJoinStage(bad)).toBe(false);
    }
    expect(doorLandingPath("rockwell", false)).toBe("/chat?room=rockwell");
    expect(doorLandingPath("rockwell", true)).toBe("/chat?room=rockwell&stage=1");
    expect(doorLandingPath("club", true)).toBe("/chat?room=club");
    expect(doorLongboardLoginHref("rockwell", false)).toBe("/login?next=%2Fchat%3Froom%3Drockwell");
    expect(doorLongboardLoginHref("rockwell", true)).toBe("/login?next=%2Fchat%3Froom%3Drockwell%26stage%3D1");
    expect(doorLongboardLoginHref("club", true)).toBe("/login?next=%2Fchat%3Froom%3Dclub");
  });

  it("isolates entitlements between club and rockwell doors", () => {
    expect(doorHasEntitlement("rockwell", ["rockwell"])).toBe(true);
    expect(doorHasEntitlement("rockwell", ["gainers", "club-room", "reader"])).toBe(false);
    expect(doorHasEntitlement("club", ["gainers"])).toBe(true);
    expect(doorHasEntitlement("club", ["club-room"])).toBe(true);
    expect(doorHasEntitlement("club", ["reader"])).toBe(true);
    expect(doorHasEntitlement("club", ["rockwell"])).toBe(false);
    expect(doorHasEntitlement("club", ["gainers", "rockwell"])).toBe(true);
    expect(doorHasEntitlement("rockwell", ["gainers", "rockwell"])).toBe(true);
  });

  it("builds Rockwell code email wording while leaving Booker Stock Club byte-for-byte unchanged", () => {
    const club = buildJoinCodeEmail("12345678", "club");
    expect(club.subject).toBe("12345678 is your Booker Stock Club code");
    expect(club.text).toBe("Your Booker Stock Club sign-in code is 12345678\n\nIt works for 10 minutes. If you didn't ask for it, you can ignore this email.");
    expect(club.html).toContain(">Booker Stock Club</p>");
    expect(club.tags).toEqual([{ name: "kind", value: "club-sign-in" }]);

    const rockwell = buildJoinCodeEmail("87654321", "rockwell");
    expect(rockwell.subject).toBe("87654321 is your Rockwell Team code");
    expect(rockwell.text).toBe("Your Rockwell Team sign-in code is 87654321\n\nIt works for 10 minutes. If you didn't ask for it, you can ignore this email.");
    expect(rockwell.html).toContain(">Rockwell Team</p>");
    expect(rockwell.html).not.toContain("Booker Stock Club");
    expect(rockwell.tags).toEqual([{ name: "kind", value: "rockwell-sign-in" }]);
  });
});

describe("join API routes with doors (#545)", () => {
  it("status: rockwell door is ready only with rockwell entitlement; rejects bad or repeated door", async () => {
    m.store.people.set("ruth@example.test", { email: "ruth@example.test", name: "Ruth Rockwell", entitlements: ["rockwell"] });
    m.store.people.set("bea@example.test", { email: "bea@example.test", name: "Bea Buyer", entitlements: ["gainers", "club-room", "reader"] });

    expect(await get("/api/members/join/status?door=rockwell&email=ruth@example.test")).toEqual({ status: 200, body: { status: "ready" } });
    expect(await get("/api/members/join/status?door=rockwell&email=bea@example.test")).toEqual({ status: 200, body: { status: "pending" } });
    expect(await get("/api/members/join/status?email=ruth@example.test")).toEqual({ status: 200, body: { status: "pending" } });
    expect(await get("/api/members/join/status?email=bea@example.test")).toEqual({ status: 200, body: { status: "ready" } });
    expect(await get("/api/members/join/status?door=admin&email=ruth@example.test")).toEqual({ status: 400, body: { error: "invalid_door" } });
    expect(await get("/api/members/join/status?door=club&door=rockwell&email=ruth@example.test")).toEqual({ status: 400, body: { error: "invalid_door" } });

    // Already signed-in browser: club-only user is NOT signed_in for rockwell; rockwell user is.
    m.chatUser = { ok: true, user: { id: "u1", email: "", role: "user" }, access: { longboard: false, shortscout: false, admin: false, member: ["gainers", "club-room", "reader"] } };
    expect(await get("/api/members/join/status?door=rockwell&email=bea@example.test")).toEqual({ status: 200, body: { status: "pending" } });
    expect(await get("/api/members/join/status?email=bea@example.test")).toEqual({ status: 200, body: { status: "signed_in" } });

    m.chatUser = { ok: true, user: { id: "u2", email: "", role: "user" }, access: { longboard: false, shortscout: false, admin: false, member: ["rockwell"] } };
    expect(await get("/api/members/join/status?door=rockwell&email=ruth@example.test")).toEqual({ status: 200, body: { status: "signed_in" } });
    expect(await get("/api/members/join/status?email=ruth@example.test")).toEqual({ status: 200, body: { status: "pending" } });
  });

  it("code: sends Rockwell email only to rockwell-entitled emails, refuses club-only and bad doors", async () => {
    m.store.people.set("ruth@example.test", { email: "ruth@example.test", name: "Ruth Rockwell", entitlements: ["rockwell"] });
    m.store.people.set("bea@example.test", { email: "bea@example.test", name: "Bea Buyer", entitlements: ["gainers", "club-room", "reader"] });

    // Bad door rejected
    expect(await post(joinCodeRoute, "/api/members/join/code", { email: "ruth@example.test", door: "other" })).toMatchObject({ status: 400, body: { error: "invalid_door" } });

    // Cross-door refusals send no email
    expect(await post(joinCodeRoute, "/api/members/join/code", { email: "bea@example.test", door: "rockwell" })).toMatchObject({ status: 404, body: { error: "no_purchase" } });
    expect(await post(joinCodeRoute, "/api/members/join/code", { email: "ruth@example.test" })).toMatchObject({ status: 404, body: { error: "no_purchase" } });
    expect(await post(joinCodeRoute, "/api/members/join/code", { email: "stranger@example.test", door: "rockwell" })).toMatchObject({ status: 404, body: { error: "no_purchase" } });
    expect(outbox).toHaveLength(0);

    // Rockwell member gets Rockwell email
    expect(await post(joinCodeRoute, "/api/members/join/code", { email: "ruth@example.test", door: "rockwell" })).toMatchObject({ status: 200, body: { sent: true } });
    expect(outbox).toHaveLength(1);
    expect(outbox[0].to).toEqual(["ruth@example.test"]);
    expect(outbox[0].subject).toMatch(/^\d{8} is your Rockwell Team code$/);
    expect(outbox[0].text).toContain("Your Rockwell Team sign-in code is");
    expect(outbox[0].tags).toEqual([{ name: "kind", value: "rockwell-sign-in" }]);

    // Club buyer (missing door -> club) still gets Booker Stock Club email
    expect(await post(joinCodeRoute, "/api/members/join/code", { email: "bea@example.test" })).toMatchObject({ status: 200, body: { sent: true } });
    expect(outbox).toHaveLength(2);
    expect(outbox[1].subject).toMatch(/^\d{8} is your Booker Stock Club code$/);
    expect(outbox[1].tags).toEqual([{ name: "kind", value: "club-sign-in" }]);
  });

  it("code: Longboard account holding rockwell gets longboard_account with the Rockwell return link", async () => {
    m.store.people.set("lb@example.test", { email: "lb@example.test", name: "Long Board", entitlements: ["rockwell"] });
    m.store.longboard.add("lb@example.test");

    expect(await post(joinCodeRoute, "/api/members/join/code", { email: "lb@example.test", door: "rockwell" })).toMatchObject({
      status: 409,
      body: { error: "longboard_account", loginUrl: "/login?next=%2Fchat%3Froom%3Drockwell" },
    });
    expect(await post(joinCodeRoute, "/api/members/join/code", { email: "lb@example.test", door: "rockwell", stage: "1" })).toMatchObject({
      status: 409,
      body: { error: "longboard_account", loginUrl: "/login?next=%2Fchat%3Froom%3Drockwell%26stage%3D1" },
    });
    expect(await post(joinCodeRoute, "/api/members/join/code", { email: "lb@example.test", door: "rockwell", stage: "2" })).toMatchObject({
      status: 409,
      body: { error: "longboard_account", loginUrl: "/login?next=%2Fchat%3Froom%3Drockwell" },
    });
    // Non-entitled Longboard account does NOT leak longboard_account
    m.store.longboard.add("otherlb@example.test");
    expect(await post(joinCodeRoute, "/api/members/join/code", { email: "otherlb@example.test", door: "rockwell" })).toMatchObject({
      status: 404,
      body: { error: "no_purchase" },
    });
    expect(outbox).toHaveLength(0);
  });

  it("verify: returns rockwell landing with and without stage, suggests member_people.name, drops bad stage, refuses cross-door and bad door", async () => {
    m.store.people.set("ruth@example.test", { email: "ruth@example.test", name: "Ruth Rockwell", entitlements: ["rockwell"] });
    m.store.people.set("bea@example.test", { email: "bea@example.test", name: "Bea Buyer", entitlements: ["gainers", "club-room", "reader"] });

    // Bad door rejected
    expect(await post(joinVerifyRoute, "/api/members/join/verify", { email: "ruth@example.test", code: "12345678", door: "nope" })).toMatchObject({
      status: 400,
      body: { error: "invalid_door" },
    });

    // 1) Rockwell sign-in without stage -> /chat?room=rockwell + suggestedName
    await post(joinCodeRoute, "/api/members/join/code", { email: "ruth@example.test", door: "rockwell" });
    const code1 = outbox.at(-1)!.text.match(/\b(\d{8})\b/)![1];
    const v1 = await post(joinVerifyRoute, "/api/members/join/verify", { email: "ruth@example.test", code: code1, door: "rockwell" });
    expect(v1.status).toBe(200);
    expect(v1.body).toEqual({ ok: true, needsName: true, name: "Ruth Rockwell", next: "/chat?room=rockwell" });
    expect(v1.cookie).toContain("lb-chat-session=");

    // 2) Rockwell sign-in with stage="1" -> /chat?room=rockwell&stage=1
    await post(joinCodeRoute, "/api/members/join/code", { email: "ruth@example.test", door: "rockwell" });
    const code2 = outbox.at(-1)!.text.match(/\b(\d{8})\b/)![1];
    const v2 = await post(joinVerifyRoute, "/api/members/join/verify", { email: "ruth@example.test", code: code2, door: "rockwell", stage: "1" });
    expect(v2.status).toBe(200);
    expect(v2.body).toEqual({ ok: true, needsName: true, name: "Ruth Rockwell", next: "/chat?room=rockwell&stage=1" });

    // 3) stage="2" or repeated stage array dropped
    await post(joinCodeRoute, "/api/members/join/code", { email: "ruth@example.test", door: "rockwell" });
    const code3 = outbox.at(-1)!.text.match(/\b(\d{8})\b/)![1];
    const v3 = await post(joinVerifyRoute, "/api/members/join/verify", { email: "ruth@example.test", code: code3, door: "rockwell", stage: "2" });
    expect(v3.status).toBe(200);
    expect(v3.body.next).toBe("/chat?room=rockwell");

    await post(joinCodeRoute, "/api/members/join/code", { email: "ruth@example.test", door: "rockwell" });
    const code4 = outbox.at(-1)!.text.match(/\b(\d{8})\b/)![1];
    const v4 = await post(joinVerifyRoute, "/api/members/join/verify", { email: "ruth@example.test", code: code4, door: "rockwell", stage: ["1", "1"] });
    expect(v4.status).toBe(200);
    expect(v4.body.next).toBe("/chat?room=rockwell");

    // 4) Cross-door verify refused: valid rockwell code cannot open club door
    await post(joinCodeRoute, "/api/members/join/code", { email: "ruth@example.test", door: "rockwell" });
    const code5 = outbox.at(-1)!.text.match(/\b(\d{8})\b/)![1];
    const sessionsBefore = m.store.sessions.length;
    const cross1 = await post(joinVerifyRoute, "/api/members/join/verify", { email: "ruth@example.test", code: code5, door: "club" });
    expect(cross1.status).toBe(403);
    expect(cross1.body).toEqual({ error: "no_access" });
    expect(cross1.cookie).toBeNull();
    expect(m.store.sessions.length).toBe(sessionsBefore);

    // 5) Cross-door verify refused: valid club code cannot open rockwell door
    await post(joinCodeRoute, "/api/members/join/code", { email: "bea@example.test" });
    const clubCode = outbox.at(-1)!.text.match(/\b(\d{8})\b/)![1];
    const cross2 = await post(joinVerifyRoute, "/api/members/join/verify", { email: "bea@example.test", code: clubCode, door: "rockwell" });
    expect(cross2.status).toBe(403);
    expect(cross2.body).toEqual({ error: "no_access" });
    expect(cross2.cookie).toBeNull();
    expect(m.store.sessions.length).toBe(sessionsBefore);

    // 6) Club verify stays byte-for-byte unchanged (no name field, /chat?room=club (the club room since 12-17) even if stage="1" sent)
    await post(joinCodeRoute, "/api/members/join/code", { email: "bea@example.test" });
    const clubCode2 = outbox.at(-1)!.text.match(/\b(\d{8})\b/)![1];
    const clubOk = await post(joinVerifyRoute, "/api/members/join/verify", { email: "bea@example.test", code: clubCode2, stage: "1" });
    expect(clubOk.status).toBe(200);
    expect(clubOk.body).toEqual({ ok: true, needsName: true, next: "/chat?room=club" });
    expect(clubOk.cookie).toContain("lb-chat-session=");
  });
});

// The sign-in door's per-address limits: code requests on closed doors, code entries on every
// door, and email lookups on the status route. Two addresses stand for two callers.
describe("per-address limits on the sign-in door", () => {
  const A = "203.0.113.10";
  const B = "198.51.100.20";
  const latestCode = () => outbox.at(-1)!.text.match(/\b(\d{8})\b/)![1];
  const slotsFor = (key: string) => m.store.slots.filter((slot) => slot.door === key).length;

  it("the limits are the ones a member never reaches", () => {
    expect([CODE_REQUESTS_IP_PER_HOUR, VERIFY_IP_PER_HOUR, STATUS_IP_PER_HOUR, STATUS_CHECKOUT_IP_PER_HOUR]).toEqual([10, 20, 10, 120]);
  });

  it("a normal member flow works end to end and uses one code slot and one verify slot", async () => {
    m.store.people.set("ruth@example.test", { email: "ruth@example.test", name: "Ruth Rockwell", entitlements: ["rockwell"] });
    expect(await post(joinCodeRoute, "/api/members/join/code", { email: "ruth@example.test", door: "rockwell" }, A)).toMatchObject({ status: 200, body: { sent: true } });
    expect(outbox.at(-1)!.subject).toMatch(/^\d{8} is your Rockwell Team code$/);
    const ok = await post(joinVerifyRoute, "/api/members/join/verify", { email: "ruth@example.test", code: latestCode(), door: "rockwell" }, A);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ ok: true, needsName: true, name: "Ruth Rockwell", next: "/chat?room=rockwell" });
    expect(ok.cookie).toContain("lb-chat-session=");
    expect(slotsFor("join-code")).toBe(1);
    expect(slotsFor("join-verify")).toBe(1);
    // Only a keyed hash of the address is ever handed to the database.
    expect(m.store.slots.every((slot) => /^[0-9a-f]{64}$/.test(slot.ipHash) && !slot.ipHash.includes("203"))).toBe(true);
    expect(m.store.slots[0].ipHash).toBe(openDoorIpHash(new Headers({ "x-forwarded-for": A })));
  });

  it("closed-door code requests: one address is stopped at the limit, whatever emails it names, and a second address is not", async () => {
    m.store.people.set("ruth@example.test", { email: "ruth@example.test", name: "Ruth Rockwell", entitlements: ["rockwell"] });
    for (let i = 0; i < CODE_REQUESTS_IP_PER_HOUR; i++) {
      expect((await post(joinCodeRoute, "/api/members/join/code", { email: `guess${i}@example.test`, door: "rockwell" }, A)).status).toBe(404);
    }
    // Over the limit: a real member's email gets the same refusal, with no lookup answer and no email.
    for (const email of ["ruth@example.test", "guess99@example.test"]) {
      expect(await post(joinCodeRoute, "/api/members/join/code", { email, door: "rockwell" }, A)).toMatchObject({ status: 429, body: { error: "too_many_codes" } });
    }
    expect(outbox).toHaveLength(0);
    expect(m.store.codes).toHaveLength(0);
    expect(slotsFor("join-code")).toBe(CODE_REQUESTS_IP_PER_HOUR);
    // Naming another closed door buys no more: the count is per address across the closed doors.
    for (const door of ["club", "ic"]) {
      expect(await post(joinCodeRoute, "/api/members/join/code", { email: "ruth@example.test", door }, A)).toMatchObject({ status: 429, body: { error: "too_many_codes" } });
    }

    // A second caller is not affected.
    expect(await post(joinCodeRoute, "/api/members/join/code", { email: "ruth@example.test", door: "rockwell" }, B)).toMatchObject({ status: 200, body: { sent: true } });
    expect(outbox).toHaveLength(1);
  });

  it("code entries: one address is stopped at the limit across many emails, even with the right code, and a second address is not", async () => {
    m.store.people.set("ruth@example.test", { email: "ruth@example.test", name: "Ruth Rockwell", entitlements: ["rockwell"] });
    await post(joinCodeRoute, "/api/members/join/code", { email: "ruth@example.test", door: "rockwell" }, B);
    const code = latestCode();
    // Spread over all four doors: the total for one address is still the one limit.
    const doors = ["rockwell", "club", "ic", "public"];
    for (let i = 0; i < VERIFY_IP_PER_HOUR; i++) {
      const tried = await post(joinVerifyRoute, "/api/members/join/verify", { email: `guess${i}@example.test`, code: "00000000", door: doors[i % 4] }, A);
      expect(tried).toMatchObject({ status: 400, body: { error: "code_expired" } });
    }
    expect(slotsFor("join-verify")).toBe(VERIFY_IP_PER_HOUR);
    for (const door of doors) {
      expect(await post(joinVerifyRoute, "/api/members/join/verify", { email: "guess@example.test", code: "00000000", door }, A)).toMatchObject({ status: 429, body: { error: "too_many_tries" } });
    }
    const attemptsBefore = m.store.codes[0].attempts;
    const stopped = await post(joinVerifyRoute, "/api/members/join/verify", { email: "ruth@example.test", code, door: "rockwell" }, A);
    expect(stopped).toMatchObject({ status: 429, body: { error: "too_many_tries" } });
    expect(stopped.cookie).toBeNull();
    expect(m.store.sessions).toHaveLength(0);
    // The refused entry never reached the code: it did not use up one of the member's five tries.
    expect(m.store.codes[0].attempts).toBe(attemptsBefore);
    expect(m.store.codes[0].consumed_at).toBeNull();

    const ok = await post(joinVerifyRoute, "/api/members/join/verify", { email: "ruth@example.test", code, door: "rockwell" }, B);
    expect(ok.status).toBe(200);
    expect(ok.cookie).toContain("lb-chat-session=");
    expect(m.store.sessions).toHaveLength(1);
  });

  it("an entry that is not eight digits gets its own answer and does not use up a try; the eight-digit code still works", async () => {
    m.store.people.set("ruth@example.test", { email: "ruth@example.test", name: "Ruth Rockwell", entitlements: ["rockwell"] });
    await post(joinCodeRoute, "/api/members/join/code", { email: "ruth@example.test", door: "rockwell" }, A);
    const code = latestCode();
    const old = await post(joinVerifyRoute, "/api/members/join/verify", { email: "ruth@example.test", code: code.slice(0, 6), door: "rockwell" }, A);
    expect(old).toMatchObject({ status: 400, body: { error: "code_length" } });
    expect(old.cookie).toBeNull();
    for (const bad of ["1234567", "123456789", "", null, 12345678, { $gt: "" }]) {
      const res = await post(joinVerifyRoute, "/api/members/join/verify", { email: "ruth@example.test", code: bad, door: "rockwell" }, B);
      expect(res).toMatchObject({ status: 400, body: { error: "code_length" } });
      expect(res.cookie).toBeNull();
    }
    expect(m.store.codes[0].attempts).toBe(0);
    // A wrong eight-digit code is still a counted try.
    const wrong = code === "00000000" ? "11111111" : "00000000";
    expect(await post(joinVerifyRoute, "/api/members/join/verify", { email: "ruth@example.test", code: wrong, door: "rockwell" }, A)).toMatchObject({ status: 400, body: { error: "wrong_code" } });
    expect(m.store.codes[0].attempts).toBe(1);
    expect((await post(joinVerifyRoute, "/api/members/join/verify", { email: "ruth@example.test", code, door: "rockwell" }, A)).status).toBe(200);
  });

  it("status lookups by email: stopped at the limit for one address only; signed-in answers are not counted", async () => {
    m.store.people.set("ruth@example.test", { email: "ruth@example.test", name: "Ruth Rockwell", entitlements: ["rockwell"] });
    m.store.people.set("bea@example.test", { email: "bea@example.test", name: "Bea Buyer", entitlements: ["gainers", "club-room", "reader"] });
    for (let i = 0; i < STATUS_IP_PER_HOUR; i++) {
      expect(await get(`/api/members/join/status?door=rockwell&email=guess${i}@example.test`, A)).toEqual({ status: 200, body: { status: "pending" } });
    }
    expect(await get("/api/members/join/status?door=rockwell&email=ruth@example.test", A)).toEqual({ status: 429, body: { error: "too_many_requests" } });
    expect(await get("/api/members/join/status?door=rockwell&email=ruth@example.test", B)).toEqual({ status: 200, body: { status: "ready" } });

    // The club page waits on this answer while a purchase arrives, so its door allows a full wait several times over.
    for (let i = 0; i < STATUS_CHECKOUT_IP_PER_HOUR; i++) {
      expect((await get("/api/members/join/status?email=bea@example.test", A)).body).toEqual({ status: "ready" });
    }
    expect(await get("/api/members/join/status?email=bea@example.test", A)).toEqual({ status: 429, body: { error: "too_many_requests" } });
    expect(await get("/api/members/join/status?email=bea@example.test", B)).toEqual({ status: 200, body: { status: "ready" } });

    // A browser that is already signed in is answered before any lookup, and is not counted.
    const before = m.store.slots.length;
    m.chatUser = { ok: true, user: { id: "u2", email: "", role: "user" }, access: { longboard: false, shortscout: false, admin: false, member: ["rockwell"] } };
    expect(await get("/api/members/join/status?door=rockwell&email=ruth@example.test", A)).toEqual({ status: 200, body: { status: "signed_in" } });
    expect(m.store.slots.length).toBe(before);
  });

  it("refuses rather than skipping the limit when the limiter cannot answer", async () => {
    m.store.people.set("ruth@example.test", { email: "ruth@example.test", name: "Ruth Rockwell", entitlements: ["rockwell"] });
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    expect((await post(joinCodeRoute, "/api/members/join/code", { email: "ruth@example.test", door: "rockwell" }, A)).status).toBe(503);
    expect((await post(joinVerifyRoute, "/api/members/join/verify", { email: "ruth@example.test", code: "12345678", door: "rockwell" }, A)).status).toBe(503);
    expect((await get("/api/members/join/status?door=rockwell&email=ruth@example.test", A)).status).toBe(503);
    expect(outbox).toHaveLength(0);
    expect(m.store.slots).toHaveLength(0);
  });
});

describe("Rockwell page and chat login chooser (#545)", () => {
  it("JoinRockwellPage redirects already-signed-in Rockwell users to landing with strict stage=1 only", async () => {
    m.chatUser = { ok: true, user: { id: "u1", email: "", role: "user" }, access: { longboard: false, shortscout: false, admin: false, member: ["rockwell"] } };
    await expect(JoinRockwellPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect:/chat?room=rockwell");
    await expect(JoinRockwellPage({ searchParams: Promise.resolve({ stage: "1" }) })).rejects.toThrow("redirect:/chat?room=rockwell&stage=1");
    await expect(JoinRockwellPage({ searchParams: Promise.resolve({ stage: "2" }) })).rejects.toThrow("redirect:/chat?room=rockwell");
    await expect(JoinRockwellPage({ searchParams: Promise.resolve({ stage: ["1", "1"] }) })).rejects.toThrow("redirect:/chat?room=rockwell");
  });

  it("JoinRockwellPage renders Rockwell heading, prompt and email prefill without leaking other params", async () => {
    const html = renderToStaticMarkup(
      await JoinRockwellPage({ searchParams: Promise.resolve({ email: "Ruth@Example.test", stage: "1", extra: "evil" }) }),
    );
    expect(html).toContain("<h1>Rockwell Team</h1>");
    expect(html).toContain("Enter the email you use with the Rockwell Team.");
    expect(html).toContain('value="ruth@example.test"');
    expect(html).toContain('data-join-step="email"');
    expect(html).not.toContain("evil");
    expect(JOIN_DOORS.rockwell.notFoundMessage).toBe(
      "We couldn't find that email on the Rockwell Team list. Use the email you signed up with, or reply to your Rockwell Team email for help.",
    );
  });

  it("ChatLogin chooser puts Rockwell fourth by default and first for rockwell rooms, carrying strict stage=1 only on room=rockwell", async () => {
    const defaultHtml = renderToStaticMarkup(await ChatLogin({ searchParams: Promise.resolve({ room: "main" }) }));
    expect(defaultHtml).toContain("Rockwell Team");
    expect(defaultHtml).toContain("Team members · sign in with your email");
    expect(defaultHtml).toContain('href="/join/rockwell"');
    expect(defaultHtml.indexOf("Booker Stock Club")).toBeLessThan(defaultHtml.indexOf("Rockwell Team"));

    const rockwellStageHtml = renderToStaticMarkup(
      await ChatLogin({ searchParams: Promise.resolve({ room: "rockwell", stage: "1" } as { room?: string; popout?: string }) }),
    );
    expect(rockwellStageHtml).toContain('href="/join/rockwell?stage=1"');
    expect(rockwellStageHtml.indexOf("Rockwell Team")).toBeLessThan(rockwellStageHtml.indexOf("Rob Booker account</strong>"));

    const rockwellBadStageHtml = renderToStaticMarkup(
      await ChatLogin({ searchParams: Promise.resolve({ room: "rockwell", stage: "2" } as { room?: string; popout?: string }) }),
    );
    expect(rockwellBadStageHtml).toContain('href="/join/rockwell"');
    expect(rockwellBadStageHtml).not.toContain("/join/rockwell?stage=");

    const rockwellRepeatedStageHtml = renderToStaticMarkup(
      await ChatLogin({ searchParams: Promise.resolve({ room: "rockwell", stage: ["1", "1"] } as unknown as { room?: string; popout?: string }) }),
    );
    expect(rockwellRepeatedStageHtml).toContain('href="/join/rockwell"');
    expect(rockwellRepeatedStageHtml).not.toContain("/join/rockwell?stage=");

    const announcementsHtml = renderToStaticMarkup(
      await ChatLogin({ searchParams: Promise.resolve({ room: "rockwell-announcements", stage: "1" } as { room?: string; popout?: string }) }),
    );
    expect(announcementsHtml).toContain('href="/join/rockwell"');
    expect(announcementsHtml.indexOf("Rockwell Team")).toBeLessThan(announcementsHtml.indexOf("Rob Booker account</strong>"));
  });
});

describe("a code whose email could not be sent (email outage)", () => {
  const down = () => {
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
  };
  const up = () => {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      outbox.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(JSON.stringify({ id: "email-1" }), { status: 200 });
    }) as typeof fetch;
  };
  const ask = (ip: string) => post(joinCodeRoute, "/api/members/join/code", { email: "ruth@example.test", door: "rockwell" }, ip);

  it("does not count toward the email's five an hour, and leaves no code behind", async () => {
    m.store.people.set("ruth@example.test", { email: "ruth@example.test", name: "Ruth Rockwell", entitlements: ["rockwell"] });
    down();
    // More failed sends than the hourly allowance, from different addresses.
    for (let i = 0; i < CODES_PER_HOUR + 2; i++) {
      expect(await ask(`203.0.113.${i + 1}`)).toMatchObject({ status: 503, body: { error: "email_unavailable" } });
      expect(m.store.codes).toHaveLength(0);
    }
    up();
    // Email is back: the member gets a code at once, and the full allowance is still theirs.
    for (let i = 0; i < CODES_PER_HOUR; i++) expect(await ask(`203.0.113.${i + 20}`)).toMatchObject({ status: 200, body: { sent: true } });
    expect(m.store.codes).toHaveLength(CODES_PER_HOUR);
    expect(outbox).toHaveLength(CODES_PER_HOUR);
    // Sent codes count exactly as before: the next one is refused, whether or not email works.
    expect(await ask("203.0.113.40")).toMatchObject({ status: 429, body: { error: "too_many_codes" } });
    down();
    expect(await ask("203.0.113.41")).toMatchObject({ status: 429, body: { error: "too_many_codes" } });
    expect(m.store.codes).toHaveLength(CODES_PER_HOUR);
  });

  it("keeps the code, and counts it, when the send's fate is unknown: the email may still arrive", async () => {
    m.store.people.set("ruth@example.test", { email: "ruth@example.test", name: "Ruth Rockwell", entitlements: ["rockwell"] });
    const lost = [
      () => Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError")), // our 8 second limit
      () => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } })), // cut off mid-way
      () => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } })),
      () => Promise.reject(new TypeError("fetch failed")),
      () => Promise.reject(new Error("anything else")),
    ];
    expect(lost).toHaveLength(CODES_PER_HOUR);
    for (let i = 0; i < lost.length; i++) {
      globalThis.fetch = lost[i] as unknown as typeof fetch;
      expect(await ask(`203.0.113.${i + 1}`)).toMatchObject({ status: 503, body: { error: "email_unavailable" } });
      expect(m.store.codes).toHaveLength(i + 1);
    }
    // Each kept code counts toward the hour, exactly as before this change.
    up();
    expect(await ask("203.0.113.50")).toMatchObject({ status: 429, body: { error: "too_many_codes" } });
    expect(outbox).toHaveLength(0);
  });

  it("forgets the code only when nothing can have been sent: no connection, or the provider said no", async () => {
    m.store.people.set("ruth@example.test", { email: "ruth@example.test", name: "Ruth Rockwell", entitlements: ["rockwell"] });
    const never = [
      () => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } })),
      () => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } })),
      async () => new Response("{}", { status: 500 }),
      async () => new Response("{}", { status: 429 }),
      async () => new Response("{}", { status: 422 }),
    ];
    for (let i = 0; i < never.length; i++) {
      globalThis.fetch = never[i] as unknown as typeof fetch;
      expect(await ask(`203.0.113.${i + 1}`)).toMatchObject({ status: 503, body: { error: "email_unavailable" } });
      expect(m.store.codes).toHaveLength(0);
    }
    // Email is not set up at all: certain, too.
    delete process.env.RESEND_API_KEY;
    expect(await ask("203.0.113.9")).toMatchObject({ status: 503, body: { error: "email_unavailable" } });
    expect(m.store.codes).toHaveLength(0);
  });

  it("still counts every ask against the address, sent or not", async () => {
    m.store.people.set("ruth@example.test", { email: "ruth@example.test", name: "Ruth Rockwell", entitlements: ["rockwell"] });
    down();
    const A = "198.51.100.77";
    for (let i = 0; i < CODE_REQUESTS_IP_PER_HOUR; i++) expect(await ask(A)).toMatchObject({ status: 503, body: { error: "email_unavailable" } });
    expect(m.store.slots.filter((slot) => slot.door === "join-code")).toHaveLength(CODE_REQUESTS_IP_PER_HOUR);
    expect(await ask(A)).toMatchObject({ status: 429, body: { error: "too_many_codes" } });
    up();
    expect(await ask(A)).toMatchObject({ status: 429, body: { error: "too_many_codes" } });
    expect(outbox).toHaveLength(0);
  });

  it("removes only the unsent code: an earlier code that was sent still works and still counts", async () => {
    m.store.people.set("ruth@example.test", { email: "ruth@example.test", name: "Ruth Rockwell", entitlements: ["rockwell"] });
    expect(await ask("203.0.113.1")).toMatchObject({ status: 200, body: { sent: true } });
    const kept = m.store.codes[0].id;
    down();
    expect(await ask("203.0.113.2")).toMatchObject({ status: 503, body: { error: "email_unavailable" } });
    expect(m.store.codes.map((row) => row.id)).toEqual([kept]);
    const code = outbox[0].text.match(/\b\d{8}\b/)?.[0];
    expect(await post(joinVerifyRoute, "/api/members/join/verify", { email: "ruth@example.test", door: "rockwell", code }, "203.0.113.3")).toMatchObject({ status: 200 });
  });
});
