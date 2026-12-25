import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// The admin tools that change a person's role, suspend them or delete their account: another admin
// cannot use them on the owner. Everything else about them is as before.
const mock = vi.hoisted(() => ({ admin: vi.fn(), profileUpdate: vi.fn(), profileDelete: vi.fn(), ban: vi.fn(), deleteUser: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireAdmin: mock.admin }));
vi.mock("@/lib/chatSessionCache", () => ({ forgetChatUser: vi.fn() }));
vi.mock("@/lib/chatStageRemove", () => ({ removeStageViewerAfterResponse: vi.fn(), removeStageMembersAfterResponse: vi.fn(), stageMemberIdOf: vi.fn(async () => null) }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: (table: string) => ({
      update: (values: Record<string, unknown>) => ({
        eq: (_col: string, id: string) => ({
          select: () => ({
            single: async () => {
              mock.profileUpdate(table, id, values);
              return { data: { id, email: "x@example.test", role: values.role, created_at: "2026-01-01" }, error: null };
            },
          }),
        }),
      }),
      delete: () => ({
        eq: async (_col: string, id: string) => {
          mock.profileDelete(table, id);
          return { error: null };
        },
      }),
    }),
    auth: {
      admin: {
        updateUserById: async (id: string, values: unknown) => {
          mock.ban(id, values);
          return { data: { user: { banned_until: null } }, error: null };
        },
        deleteUser: async (id: string) => {
          mock.deleteUser(id);
          return { error: null };
        },
      },
    },
  }),
}));

import { DELETE } from "@/app/api/admin/users/[id]/route";
import { POST as ROLE } from "@/app/api/admin/users/[id]/role/route";
import { POST as SUSPEND } from "@/app/api/admin/users/[id]/suspension/route";
import { isOwnerProtectedFrom } from "@/lib/chatOwner";

const OWNER = "00000000-0000-4000-8000-000000000001";
const ADMIN = "00000000-0000-4000-8000-000000000002";
const MEMBER = "00000000-0000-4000-8000-000000000003";
const as = (id: string) => mock.admin.mockResolvedValue({ ok: true, user: { id, email: "a@example.test", role: "admin" } });
const req = (method: string, body?: unknown) => new NextRequest("https://longboard.example.test/api/admin/users/x", { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const REFUSAL = { error: "owner_protected", message: "Only the owner can change the owner's account." };

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.example.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
  process.env.CHAT_OWNER_ACCOUNT_ID = OWNER;
});

describe("another admin and the owner's account", () => {
  it("cannot change the owner's role", async () => {
    as(ADMIN);
    for (const role of ["user", "admin"]) {
      const res = await ROLE(req("POST", { role }), ctx(OWNER));
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual(REFUSAL);
    }
    expect(mock.profileUpdate).not.toHaveBeenCalled();
  });

  it("cannot suspend the owner or lift a suspension", async () => {
    as(ADMIN);
    for (const suspended of [true, false]) {
      const res = await SUSPEND(req("POST", { suspended }), ctx(OWNER));
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual(REFUSAL);
    }
    expect(mock.ban).not.toHaveBeenCalled();
  });

  it("cannot delete the owner", async () => {
    as(ADMIN);
    const res = await DELETE(req("DELETE"), ctx(OWNER.toUpperCase()));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(REFUSAL);
    expect(mock.deleteUser).not.toHaveBeenCalled();
    expect(mock.profileDelete).not.toHaveBeenCalled();
  });
});

describe("everything else is as before", () => {
  it("an admin still changes, suspends and deletes other people", async () => {
    as(ADMIN);
    expect((await ROLE(req("POST", { role: "admin" }), ctx(MEMBER))).status).toBe(200);
    expect(mock.profileUpdate).toHaveBeenCalledWith("profiles", MEMBER, expect.objectContaining({ role: "admin" }));
    expect((await SUSPEND(req("POST", { suspended: true }), ctx(MEMBER))).status).toBe(200);
    expect(mock.ban).toHaveBeenCalledWith(MEMBER, { ban_duration: "876000h" });
    expect((await DELETE(req("DELETE"), ctx(MEMBER))).status).toBe(200);
    expect(mock.deleteUser).toHaveBeenCalledWith(MEMBER);
  });

  it("the owner still manages other admins, and keeps the existing limits on their own account", async () => {
    as(OWNER);
    expect((await ROLE(req("POST", { role: "user" }), ctx(ADMIN))).status).toBe(200);
    expect((await SUSPEND(req("POST", { suspended: true }), ctx(ADMIN))).status).toBe(200);
    expect((await DELETE(req("DELETE"), ctx(ADMIN))).status).toBe(200);
    expect((await ROLE(req("POST", { role: "admin" }), ctx(OWNER))).status).toBe(200);
    expect(await (await ROLE(req("POST", { role: "user" }), ctx(OWNER))).json()).toEqual({ error: "cannot_demote_self" });
    expect(await (await SUSPEND(req("POST", { suspended: true }), ctx(OWNER))).json()).toEqual({ error: "cannot_suspend_self" });
    expect(await (await DELETE(req("DELETE"), ctx(OWNER))).json()).toEqual({ error: "cannot_delete_self" });
  });

  it("a non-admin is still turned away first", async () => {
    mock.admin.mockResolvedValue({ ok: false, status: 403, error: "admin_only" });
    expect(await (await ROLE(req("POST", { role: "user" }), ctx(OWNER))).json()).toEqual({ error: "admin_only" });
  });

  it("the owner rule itself", () => {
    const env = { CHAT_OWNER_ACCOUNT_ID: OWNER };
    expect(isOwnerProtectedFrom(OWNER, ADMIN, env)).toBe(true);
    expect(isOwnerProtectedFrom(OWNER, OWNER, env)).toBe(false);
    expect(isOwnerProtectedFrom(MEMBER, ADMIN, env)).toBe(false);
    expect(isOwnerProtectedFrom(OWNER, ADMIN, {})).toBe(false);
    expect(isOwnerProtectedFrom(OWNER, ADMIN, { CHAT_OWNER_ACCOUNT_ID: "not-an-id" })).toBe(false);
  });
});
