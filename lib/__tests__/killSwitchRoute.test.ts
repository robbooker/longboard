import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// The global order switch: every signed-in member reads it, only an admin changes it.
const mock = vi.hoisted(() => ({ current: vi.fn(), update: vi.fn(), insert: vi.fn(), row: { order_submission_enabled: true, updated_at: "2020-01-01T00:00:00.000Z", updated_by_email: "admin@example.test" } }));

// The real gates from lib/auth.ts, over a signed-in person the test chooses.
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/auth", async () => {
  const requireUser = async () => mock.current();
  const requireAdmin = async () => {
    const result = await mock.current();
    if (!result.ok) return result;
    return result.user.role === "admin" ? result : { ok: false, status: 403, error: "admin_only" };
  };
  return { requireUser, requireAdmin, getCurrentUser: requireUser };
});
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: (table: string) => ({
      select: () => ({ eq: () => ({ single: async () => ({ data: mock.row, error: null }) }) }),
      update: (values: Record<string, unknown>) => ({
        eq: async () => {
          mock.update(table, values);
          Object.assign(mock.row, values);
          return { error: null };
        },
      }),
      insert: async (values: unknown) => {
        mock.insert(table, values);
        return { error: null };
      },
    }),
  }),
}));

import { GET, POST } from "@/app/api/settings/kill-switch/route";

const MEMBER = { ok: true, user: { id: "00000000-0000-4000-8000-000000000001", email: "member@example.test", role: "user" } };
const ADMIN = { ok: true, user: { id: "00000000-0000-4000-8000-000000000002", email: "admin@example.test", role: "admin" } };
const post = (enabled: unknown) => new NextRequest("https://longboard.example.test/api/settings/kill-switch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }) });
const get = () => new NextRequest("https://longboard.example.test/api/settings/kill-switch");

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.example.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
  delete process.env.DISABLE_ORDER_SUBMISSION;
  Object.assign(mock.row, { order_submission_enabled: true, updated_at: "2020-01-01T00:00:00.000Z", updated_by_email: "admin@example.test" });
});

describe("POST /api/settings/kill-switch", () => {
  it("refuses a signed-in member, in plain words, and changes nothing", async () => {
    mock.current.mockResolvedValue(MEMBER);
    for (const enabled of [false, true]) {
      const res = await POST(post(enabled));
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "admin_only", message: "Only an admin can change the order switch." });
    }
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.insert).not.toHaveBeenCalled();
    expect(mock.row.order_submission_enabled).toBe(true);
  });

  it("refuses a signed-out caller", async () => {
    mock.current.mockResolvedValue({ ok: false, status: 401, error: "unauthenticated" });
    const res = await POST(post(false));
    expect(res.status).toBe(401);
    expect(mock.update).not.toHaveBeenCalled();
  });

  it("lets an admin turn orders off and records who did it", async () => {
    mock.current.mockResolvedValue(ADMIN);
    const res = await POST(post(false));
    expect(res.status).toBe(200);
    expect((await res.json()).orderSubmissionEnabled).toBe(false);
    expect(mock.update).toHaveBeenCalledWith("app_settings", expect.objectContaining({ order_submission_enabled: false, updated_by: ADMIN.user.id, updated_by_email: ADMIN.user.email }));
    expect(mock.insert).toHaveBeenCalledWith("app_settings_history", expect.objectContaining({ old_value: true, new_value: false, changed_by: ADMIN.user.id, source: "ui" }));
  });

  it("keeps the admin's existing checks: a bad body and the server override", async () => {
    mock.current.mockResolvedValue(ADMIN);
    expect((await POST(post("yes"))).status).toBe(400);
    process.env.DISABLE_ORDER_SUBMISSION = "true";
    expect((await POST(post(true))).status).toBe(409);
    expect(mock.update).not.toHaveBeenCalled();
  });
});

describe("GET /api/settings/kill-switch", () => {
  it("still answers every signed-in member", async () => {
    for (const who of [MEMBER, ADMIN]) {
      mock.current.mockResolvedValue(who);
      const res = await GET(get());
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ orderSubmissionEnabled: true, effectiveEnabled: true });
    }
  });
});
