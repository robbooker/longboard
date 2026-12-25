import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CODE_DIGITS } from "@/lib/members/doors";
import { CHECKOUT_SESSION_RE, joinCodeHash, joinCodeMatches, newJoinCode, redeemJoinCode } from "@/lib/members/join";

// #384: the club sign-up codes.
describe("join codes", () => {
  it("are eight digits, stored only as a hash tied to their row", () => {
    expect(CODE_DIGITS).toBe(8);
    for (let i = 0; i < 50; i++) expect(newJoinCode()).toMatch(/^\d{8}$/);
    const hash = joinCodeHash("row-1", "01234567");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain("01234567");
    expect(joinCodeHash("row-2", "01234567")).not.toBe(hash);
  });
  it("are spread evenly over all eight digits, leading zeros included", () => {
    const N = 20_000;
    const counts = Array.from({ length: 8 }, () => new Array<number>(10).fill(0));
    let low = 0;
    for (let i = 0; i < N; i++) {
      const code = newJoinCode();
      if (code < "10000000") low++;
      for (let p = 0; p < 8; p++) counts[p][Number(code[p])]++;
    }
    // Each digit is expected N/10 = 2,000 times in each place (standard deviation about 42).
    for (const place of counts) for (const seen of place) expect(Math.abs(seen - N / 10)).toBeLessThan(300);
    // A tenth of all codes start with a zero: they are padded, not dropped or shortened.
    expect(Math.abs(low - N / 10)).toBeLessThan(300);
  });
  it("match only the exact code for that row", () => {
    const hash = joinCodeHash("row-1", "01234567");
    expect(joinCodeMatches("row-1", "01234567", hash)).toBe(true);
    expect(joinCodeMatches("row-1", " 01234567 ", hash)).toBe(true);
    expect(joinCodeMatches("row-1", "01234568", hash)).toBe(false);
    expect(joinCodeMatches("row-2", "01234567", hash)).toBe(false);
    for (const bad of [1234567, 12345678, "1234567", "123456789", "abcdefgh", "0123 4567", null, undefined]) expect(joinCodeMatches("row-1", bad, hash)).toBe(false);
  });
  it("never accept a six-digit entry, even against a six-digit code sent before the change", () => {
    const oldHash = joinCodeHash("row-1", "012345");
    expect(joinCodeMatches("row-1", "012345", oldHash)).toBe(false);
    expect(joinCodeMatches("row-1", "01234500", oldHash)).toBe(false);
  });
  it("answer an entry that is not eight digits with its own result, without reading or counting anything", async () => {
    const db = { from: () => { throw new Error("the database must not be touched"); } } as unknown as SupabaseClient;
    for (const short of ["012345", " 012345 ", "1", "1234567", "123456789", "", "abcdefgh", null, undefined, 12345678, { $gt: "" }]) {
      expect(await redeemJoinCode(db, "bea@example.test", short)).toBe("code_length");
    }
  });
  it("accept only Stripe checkout session ids in the link", () => {
    expect(CHECKOUT_SESSION_RE.test("cs_test_a1B2c3D4e5F6g7H8")).toBe(true);
    expect(CHECKOUT_SESSION_RE.test("cs_live_a1B2c3D4e5F6g7H8")).toBe(true);
    for (const bad of ["{CHECKOUT_SESSION_ID}", "cs_test_", "pi_test_a1B2c3D4e5F6", "cs_test_abc'--"]) expect(CHECKOUT_SESSION_RE.test(bad)).toBe(false);
  });
});
