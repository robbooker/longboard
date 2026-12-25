import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { NEWSLETTER_SIGNUPS_IP_PER_HOUR, claimNewsletterSlot, newsletterIpHash, newsletterLimitKey } from "@/lib/newsletterRateLimit";

const SECRET = "test-secret-not-a-real-key";
const from = (ip: string) => new Headers({ "x-forwarded-for": `${ip}, 10.0.0.1` });

/** A stand-in for the durable store: counts claims per key and address hash, like the SQL function. */
function fakeStore() {
  const counts = new Map<string, number>();
  const rpc = vi.fn(async (name: string, args: { p_door: string; p_ip_hash: string; p_ip_limit: number; p_global_limit: number; p_window_seconds: number }) => {
    expect(name).toBe("claim_open_door_code_slot");
    const key = `${args.p_door}|${args.p_ip_hash}`;
    const used = counts.get(key) ?? 0;
    if (used >= args.p_ip_limit) return { data: "ip_rate_limited", error: null };
    counts.set(key, used + 1);
    return { data: "ok", error: null };
  });
  return { rpc } as unknown as { rpc: ReturnType<typeof vi.fn> } & Parameters<typeof claimNewsletterSlot>[0];
}

describe("newsletter sign-up limit", () => {
  it("uses keys the durable store accepts", () => {
    for (const list of ["kit", "site"] as const) expect(newsletterLimitKey(list)).toMatch(/^[a-z0-9][a-z0-9-]{1,40}$/);
    expect(newsletterLimitKey("kit")).not.toBe(newsletterLimitKey("site"));
  });

  it("stores a keyed hash of the address, never the address", () => {
    const hash = newsletterIpHash(from("203.0.113.7"), SECRET);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain("203.0.113.7");
    expect(newsletterIpHash(from("203.0.113.7"), SECRET)).toBe(hash);
    expect(newsletterIpHash(from("203.0.113.8"), SECRET)).not.toBe(hash);
    expect(newsletterIpHash(from("203.0.113.7"), "another-secret")).not.toBe(hash);
    expect(newsletterIpHash(from("203.0.113.7"), "")).toBeNull();
  });

  it("lets normal use through and stops one address after its hourly allowance", async () => {
    const db = fakeStore();
    for (let i = 0; i < NEWSLETTER_SIGNUPS_IP_PER_HOUR; i++) expect(await claimNewsletterSlot(db, "kit", from("203.0.113.7"), SECRET)).toBe("ok");
    expect(await claimNewsletterSlot(db, "kit", from("203.0.113.7"), SECRET)).toBe("ip_rate_limited");
    // Another address, and the other list, are counted on their own.
    expect(await claimNewsletterSlot(db, "kit", from("203.0.113.8"), SECRET)).toBe("ok");
    expect(await claimNewsletterSlot(db, "site", from("203.0.113.7"), SECRET)).toBe("ok");
    const args = db.rpc.mock.calls[0][1];
    expect(args).toMatchObject({ p_door: "newsletter-kit", p_ip_limit: NEWSLETTER_SIGNUPS_IP_PER_HOUR, p_window_seconds: 3600 });
    expect(args.p_global_limit).toBeGreaterThan(1_000_000);
    expect(NEWSLETTER_SIGNUPS_IP_PER_HOUR).toBeGreaterThanOrEqual(10);
  });

  it("answers unavailable, never limited, when the limiter cannot answer", async () => {
    expect(await claimNewsletterSlot(null, "kit", from("203.0.113.7"), SECRET)).toBe("unavailable");
    expect(await claimNewsletterSlot(fakeStore(), "kit", from("203.0.113.7"), "")).toBe("unavailable");
    const failing = { rpc: vi.fn(async () => ({ data: null, error: { message: "down" } })) } as unknown as Parameters<typeof claimNewsletterSlot>[0];
    expect(await claimNewsletterSlot(failing, "kit", from("203.0.113.7"), SECRET)).toBe("unavailable");
    const throwing = { rpc: vi.fn(async () => { throw new Error("network"); }) } as unknown as Parameters<typeof claimNewsletterSlot>[0];
    expect(await claimNewsletterSlot(throwing, "kit", from("203.0.113.7"), SECRET)).toBe("unavailable");
    const odd = { rpc: vi.fn(async () => ({ data: "global_rate_limited", error: null })) } as unknown as Parameters<typeof claimNewsletterSlot>[0];
    expect(await claimNewsletterSlot(odd, "kit", from("203.0.113.7"), SECRET)).toBe("unavailable");
  });
});

describe("newsletter sign-up routes", () => {
  const kit = readFileSync("app/api/subscribe/route.ts", "utf8");
  const site = readFileSync("app/api/newsletter/subscribe/route.ts", "utf8");

  it("both claim a slot after the email check and before anything is saved or sent, and answer 429 when limited", () => {
    for (const [source, list, action] of [[kit, "kit", "fetch(KIT_ENDPOINT"], [site, "site", '.from("newsletter_subscribers")']] as const) {
      const claim = source.indexOf(`claimNewsletterSlot(`);
      expect(claim).toBeGreaterThan(source.indexOf("EMAIL_RE.test(email)"));
      expect(claim).toBeLessThan(source.indexOf(action));
      expect(source).toContain(`"${list}", req.headers)`);
      expect(source).toMatch(/slot === "ip_rate_limited"[\s\S]{0,120}too_many_requests[\s\S]{0,40}status: 429/);
    }
  });

  it("the Kit route no longer writes the subscriber's email to the log", () => {
    expect(kit).not.toMatch(/console\.\w+\([^)]*\$\{email\}/);
  });
});
