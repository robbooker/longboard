import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as list, POST as create } from "@/app/api/admin/invites/route";
import { POST as reset } from "@/app/api/admin/invites/[id]/reset/route";
import { POST as bulk } from "@/app/api/admin/invites/bulk-reset/route";
import { POST as claim } from "@/app/api/invites/claim/route";
import { hashInviteToken } from "@/lib/invites";

const db = vi.hoisted(() => ({ from: vi.fn(), createUser: vi.fn(), updateUserById: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ from: db.from, auth: { admin: db } }) }));
vi.mock("@/lib/auth", () => ({
  requireAdmin: async () => ({ ok: true, user: { id: "staff", email: "staff@example.test" } }),
}));

const email = "member@example.test";
const token = "test-token";
const daysAgo = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
const pending = { status: "pending", created_at: daysAgo(60), invite_token_created_at: daysAgo(1), id: "i1", email, accepted_at: null, revoked_at: null, invite_token_hash: hashInviteToken(token) };
const request = (body: unknown) => new NextRequest("https://app.test", { method: "POST", body: JSON.stringify(body) });
const take = () => claim(request({ token, password: "test-password" }));
const renew = () => reset(request({}), { params: Promise.resolve({ id: pending.id }) });

type Row = Record<string, unknown>;
let invites: Row[];
let profiles: Row[];

beforeEach(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test");
  vi.clearAllMocks();
  invites = [{ ...pending }];
  profiles = [{ id: "u1", email, role: "user" }];
  db.createUser.mockResolvedValue({ data: { user: { id: "new" } }, error: null });
  db.updateUserById.mockResolvedValue({ error: null });

  // Apply filters and writes together when each query runs.
  db.from.mockImplementation((table: string) => {
    const filters: Row = {};
    let current = (_row: Row) => true;
    let patch: Row | undefined;
    let insert: Row | undefined;
    const run = () => {
      const rows = table === "profiles" ? profiles : invites;
      if (insert) {
        rows.push(insert);
        return [insert];
      }
      return rows.filter((row) => current(row) && Object.entries(filters).every(([key, value]) => row[key] === value))
        .map((row) => ({ ...Object.assign(row, patch) }));
    };
    const eq = (key: string, value: unknown) => { filters[key] = value; return query; };
    const single = () => ({ data: run()[0] ?? null, error: null });
    const query = {
      or: (filter: string) => {
        const parts = /^invite_token_created_at[.]gt[.](.+),and[(]invite_token_created_at[.]is[.]null,created_at[.]gte[.](.+)[)]$/.exec(filter);
        if (!parts) throw new Error("Unexpected date filter");
        current = (row) => row.invite_token_created_at == null
          ? String(row.created_at) >= parts[2] : String(row.invite_token_created_at) > parts[1];
        return query;
      },
      eq, is: eq, ilike: eq, single, maybeSingle: single,
      select: () => query, order: () => query, limit: () => query,
      update: (values: Row) => { patch = values; return query; },
      insert: (values: Row) => { insert = values; return query; },
      then: (resolve: (result: unknown) => void) => resolve({ data: run(), error: null }),
    };
    return query;
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it.each(["admin", "owner"])("respects the %s role across invite operations", async (role) => {
  profiles.push({ id: "u2", email, role });
  for (const response of [await create(request({ email: email.toUpperCase() })), await renew()]) {
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "privileged_account" });
  }
  const other = "new@example.test";
  const batch = await bulk(request({ emails: [email, other] }));
  expect(await batch.json()).toMatchObject({ skipped: 1, results: [{ email: other, ok: true }] });
  expect(invites[0]).toEqual(pending);
  const response = await take();
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "invite_not_available" });
  expect(invites[0]).toEqual(pending);
  expect(db.updateUserById).not.toHaveBeenCalled();
  expect(db.createUser).not.toHaveBeenCalled();
});

it("issues and renews member links", async () => {
  expect((await create(request({ email }))).status).toBe(200);
  const first = invites[0].invite_token_hash;
  expect(first).not.toBe(pending.invite_token_hash);
  expect((await renew()).status).toBe(200);
  expect(invites[0].invite_token_hash).not.toBe(first);
  expect(await (await bulk(request({ emails: [email] }))).json()).toMatchObject({
    skipped: 0, results: [{ email, ok: true, reset: true }],
  });
});

it("accepts a member link once", async () => {
  const responses = await Promise.all([take(), take()]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 404]);
  expect(await responses.find((r) => r.ok)?.json()).toEqual({ email, userId: "u1" });
  expect(db.updateUserById).toHaveBeenCalledTimes(1);
  expect(db.updateUserById).toHaveBeenCalledWith("u1", { password: "test-password", email_confirm: true });
  expect(db.createUser).not.toHaveBeenCalled();
});

it.each([true, false])("allows retry after an account error (existing %s)", async (existing) => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  if (!existing) profiles = [];
  const write = existing ? db.updateUserById : db.createUser;
  write.mockResolvedValueOnce({ error: { message: "unavailable" } });
  expect((await take()).status).toBe(500);
  expect(invites[0]).toEqual(pending);
  expect(await (await take()).json()).toEqual({ email, userId: existing ? "u1" : "new" });
  expect(write).toHaveBeenCalledTimes(2);
});

it.each(["accepted_at", "revoked_at"])("respects %s", async (field) => {
  invites[0][field] = new Date().toISOString();
  expect((await take()).status).toBe(404);
  expect(db.updateUserById).not.toHaveBeenCalled();
});

it.each([
  [29, false, 200], [31, false, 404], [29, true, 200], [31, true, 404],
] as const)("checks a %i day link (legacy %s)", async (age, legacy, status) => {
  invites[0].invite_token_created_at = legacy ? null : daysAgo(age);
  if (legacy) invites[0].created_at = daysAgo(age);
  const result = await list(new NextRequest("https://app.test"));
  expect(await result.json()).toMatchObject({ invites: [{ status: status === 200 ? "pending" : "expired" }] });
  const response = await take();
  expect(response.status).toBe(status);
  if (status === 404) {
    expect(await response.json()).toEqual({ error: "invite_not_available" });
    expect(invites[0].accepted_at).toBeNull();
    expect(db.updateUserById).not.toHaveBeenCalled();
  }
});

it("renews an expired link on reset", async () => {
  invites[0].invite_token_created_at = daysAgo(31);
  const { invite_link } = await (await renew()).json();
  const fresh = new URL(invite_link).pathname.split("/").pop();
  expect((await claim(request({ token: fresh, password: "test-password" }))).status).toBe(200);
});

it("preserves completed invite statuses in the admin list", async () => {
  invites = ["accepted", "revoked"].map((status) => ({ ...pending, status, invite_token_created_at: daysAgo(31) }));
  const result = await list(new NextRequest("https://app.test"));
  expect(await result.json()).toMatchObject({ invites: [{ status: "accepted" }, { status: "revoked" }] });
});

it("shows the returned status and offers reset for expired invites", () => {
  const page = readFileSync("app/admin/AdminClient.tsx", "utf8");
  expect(page).toContain("<StatusPill status={inv.status}");
  expect(page).toMatch(/inv.status !== "pending" && \(\s*<button\s+onClick=.*kind: "reset"/);
});
