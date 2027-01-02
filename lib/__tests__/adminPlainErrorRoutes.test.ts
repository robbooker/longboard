import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PLAIN_ERROR_MESSAGE } from "@/lib/plainError";

// Admin routes (and the invite claim) when the database or the sign-in service fails: the caller
// gets a code and the plain sentence, the real reason is in the server log, and the one reason
// meant for the person (a password turned down as too weak) is still passed on.
const RAW = 'relation "public.secret_table" violates constraint "secret_table_pkey"';
const mock = vi.hoisted(() => ({ admin: vi.fn(), user: vi.fn(), result: vi.fn(), createUser: vi.fn(), listUsers: vi.fn(), sameEmail: vi.fn(), from: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireAdmin: mock.admin, requireUser: mock.user, profileEmailIsSignInEmail: mock.sameEmail }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    // Every query chain ends in the answer the test set, whatever it is asked.
    const chain: Record<string, unknown> = {};
    const answer = () => Promise.resolve(mock.result());
    const self = new Proxy(chain, {
      get: (_target, prop) => {
        if (prop === "then") return (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => answer().then(resolve, reject);
        if (prop === "maybeSingle" || prop === "single") return answer;
        return () => self;
      },
    });
    return { from: (table: string) => (mock.from(table), self), auth: { admin: { createUser: mock.createUser, listUsers: mock.listUsers, updateUserById: mock.createUser } } };
  },
}));

import { GET as AUDIT } from "@/app/api/admin/audit/route";
import { GET as INVITES } from "@/app/api/admin/invites/route";
import { POST as ACCEPT } from "@/app/api/admin/invites/accept/route";
import { GET as CURRENT } from "@/app/api/admin/invites/current/route";
import { POST as BULK_RESET } from "@/app/api/admin/invites/bulk-reset/route";
import { GET as ARCHIVE } from "@/app/api/admin/morning-email/archive/route";
import { GET as USERS } from "@/app/api/admin/users/route";
import { POST as CLAIM } from "@/app/api/invites/claim/route";
import { makeBoardroomPost } from "@/lib/admin/boardroomCrud";

const req = (path: string, method = "GET", body?: unknown) => new NextRequest(`https://longboard.example.test${path}`, { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
let log: { mock: { calls: unknown[][] } };
const logged = () => log.mock.calls.map((call) => String(call[0])).join("\n");

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.example.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
  const signedIn = { ok: true, user: { id: "00000000-0000-4000-8000-000000000001", email: "a@example.test", role: "admin" } };
  mock.admin.mockResolvedValue(signedIn);
  mock.user.mockResolvedValue(signedIn);
  mock.result.mockReturnValue({ data: null, error: { message: RAW, code: "23505" } });
  mock.sameEmail.mockResolvedValue(true);
  mock.listUsers.mockResolvedValue({ data: { users: [] }, error: null });
  log = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("admin routes answer a database failure in plain words", () => {
  const cases: [string, string, () => Promise<Response>][] = [
    ["audit", "fetch_failed", () => AUDIT(req("/api/admin/audit?type=orders"))],
    ["invites list", "fetch_failed", () => INVITES(req("/api/admin/invites"))],
    ["invite accept", "update_failed", () => ACCEPT(req("/api/admin/invites/accept", "POST"))],
    ["invite current", "fetch_failed", () => CURRENT(req("/api/admin/invites/current"))],
    ["users", "profiles_fetch_failed", () => USERS(req("/api/admin/users"))],
    ["boardroom add", "insert_failed", () => makeBoardroomPost("boardroom_events", ["title"])(req("/api/admin/boardroom/events", "POST", { cohort: "cohort-1", title: "x" }))],
  ];
  for (const [name, code, call] of cases) {
    it(name, async () => {
      const res = await call();
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body).toEqual({ error: code, message: PLAIN_ERROR_MESSAGE });
      expect(JSON.stringify(body)).not.toContain("secret_table");
      expect(logged()).toContain(RAW);
    });
  }

  it("the morning email archive, whose page shows the error field itself", async () => {
    const res = await ARCHIVE(req("/api/admin/morning-email/archive"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: PLAIN_ERROR_MESSAGE });
    expect(logged()).toContain(RAW);
  });

  it("a bulk invite reset reports each failed email without the database's words", async () => {
    const res = await BULK_RESET(req("/api/admin/invites/bulk-reset", "POST", { emails: ["new@example.test"] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ skipped: 0, results: [{ email: "new@example.test", ok: false, error: PLAIN_ERROR_MESSAGE }] });
    expect(logged()).toContain(RAW);
  });
});

describe("claiming an invite", () => {
  const claim = () => CLAIM(req("/api/invites/claim", "POST", { token: "t".repeat(40), password: "long-enough-password" }));
  // The link is read (with its dates), then taken, then the profile is looked up.
  const pendingInvite = () => { const row = { id: "i1", email: "new@example.test", accepted_at: null, revoked_at: null, status: "pending", created_at: new Date().toISOString(), invite_token_created_at: new Date().toISOString() }; mock.result.mockReturnValueOnce({ data: row, error: null }).mockReturnValueOnce({ data: row, error: null }).mockReturnValueOnce({ data: [], error: null }); };

  it("a password too long for the sign-in service is refused up front with its own reason", async () => {
    const res = await CLAIM(req("/api/invites/claim", "POST", { token: "t".repeat(40), password: "p".repeat(73) }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "password_too_long" });
  });

  it("a database failure is answered in plain words", async () => {
    const res = await claim();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "invite_lookup_failed", message: PLAIN_ERROR_MESSAGE });
    expect(logged()).toContain(RAW);
  });

  it("a sign-in service failure is answered in plain words", async () => {
    pendingInvite();
    mock.createUser.mockResolvedValue({ data: { user: null }, error: { message: RAW, code: "unexpected_failure" } });
    const res = await claim();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "user_create_failed", message: PLAIN_ERROR_MESSAGE });
    expect(logged()).toContain(RAW);
  });

  it("a password turned down as too weak still says so", async () => {
    pendingInvite();
    mock.createUser.mockResolvedValue({ data: { user: null }, error: { message: "Password is too easy to guess.", code: "weak_password" } });
    const res = await claim();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "user_create_failed", message: "Password is too easy to guess." });
  });
});

describe("a person's own invite is found only by the email they sign in with", () => {
  it("accepts and shows the invite when the profile email is the sign-in email, as before", async () => {
    const invite = { id: "i1", email: "a@example.test", accepted_at: null, revoked_at: null, status: "pending" };
    mock.result.mockReturnValue({ data: invite, error: null });
    expect(await (await ACCEPT(req("/api/admin/invites/accept", "POST"))).json()).toEqual({ accepted: true, invite });
    expect(await (await CURRENT(req("/api/admin/invites/current"))).json()).toEqual({ invite });
  });

  it("does nothing, and reads nothing, when the profile email is not the sign-in email", async () => {
    mock.sameEmail.mockResolvedValue(false);
    const accept = await ACCEPT(req("/api/admin/invites/accept", "POST"));
    expect(accept.status).toBe(200);
    expect(await accept.json()).toEqual({ accepted: false });
    const current = await CURRENT(req("/api/admin/invites/current"));
    expect(current.status).toBe(200);
    expect(await current.json()).toEqual({ invite: null });
    expect(mock.from).not.toHaveBeenCalled();
  });
});
