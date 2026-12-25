import { beforeEach, describe, expect, it, vi } from "vitest";

// profileEmailIsSignInEmail: the profile row's email against the sign-in account's own.
const mock = vi.hoisted(() => ({ getUser: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: mock.getUser } }) }));

import { profileEmailIsSignInEmail } from "@/lib/auth";

const ID = "00000000-0000-4000-8000-000000000001";
const profile = (email: string) => ({ id: ID, email, role: "user" as const });
const signedInAs = (id: string | null, email?: string) => mock.getUser.mockResolvedValue({ data: { user: id ? { id, email } : null } });

beforeEach(() => vi.clearAllMocks());

describe("profile email against the sign-in email", () => {
  it("matches when they are the same, letter case and outer spaces aside", async () => {
    signedInAs(ID, "member@example.test");
    expect(await profileEmailIsSignInEmail(profile("member@example.test"))).toBe(true);
    expect(await profileEmailIsSignInEmail(profile(" Member@Example.test "))).toBe(true);
  });

  it("does not match a different email, another account, a sign-in with no email or no sign-in", async () => {
    signedInAs(ID, "member@example.test");
    expect(await profileEmailIsSignInEmail(profile("other@example.test"))).toBe(false);
    signedInAs("00000000-0000-4000-8000-000000000002", "member@example.test");
    expect(await profileEmailIsSignInEmail(profile("member@example.test"))).toBe(false);
    signedInAs(ID, undefined);
    expect(await profileEmailIsSignInEmail(profile(""))).toBe(false);
    signedInAs(null);
    expect(await profileEmailIsSignInEmail(profile("member@example.test"))).toBe(false);
  });
});
