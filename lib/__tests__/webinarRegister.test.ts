import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createWebinarRateLimiter, defaultWebinarRateLimiter } from "@/lib/webinar/rateLimit";
import {
  buildWebinarConfirmationEmail,
  parseWebinarFirstName,
  registerForWebinar,
  sanitizeCodePoints,
  sanitizeReferrer,
  supabaseWebinarRegistrationStore,
} from "@/lib/webinar/register";
import { SECOND_PAYCHECK_WEBINAR, type WebinarConfig } from "@/lib/webinar/secondPaycheck";
import { WATCH_COOKIE_NAME } from "@/lib/webinar/watch";

type StoredRow = {
  id: string;
  webinar_slug: string;
  first_name: string;
  email: string;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  utm_term: string | null;
  referrer: string | null;
  flagged: boolean;
  watch_token: string;
  confirmation_sent_at: string | null;
  created_at: string;
  updated_at: string;
};

type Filter =
  | { kind: "eq"; col: keyof StoredRow; val: unknown }
  | { kind: "is"; col: keyof StoredRow; val: null }
  | { kind: "gte"; col: keyof StoredRow; val: string }
  | { kind: "lte"; col: keyof StoredRow; val: string };

function fakeWatchToken(seed: string): string {
  return createHash("sha256").update(`watch-token:${seed}`).digest("hex");
}

/** Minimal fake of the Supabase query builder covering every call supabaseWebinarRegistrationStore makes. */
function createFakeSupabase(now: () => Date = () => new Date()) {
  const rows: StoredRow[] = [];
  let seq = 0;

  const matches = (row: StoredRow, filters: Filter[]) =>
    filters.every((f) => {
      if (f.kind === "eq") return row[f.col] === f.val;
      if (f.kind === "is") return row[f.col] === null;
      const cur = row[f.col];
      if (typeof cur !== "string") return false;
      if (f.kind === "gte") return cur >= f.val;
      return cur <= f.val;
    });

  const pick = (row: StoredRow, columns: string) => {
    if (columns === "*") return { ...row };
    const out: Record<string, unknown> = {};
    for (const col of columns.split(",").map((c) => c.trim())) {
      out[col] = row[col as keyof StoredRow];
    }
    return out;
  };

  const client = {
    from(table: string) {
      if (table !== "webinar_registrations") {
        throw new Error(`Unexpected table: ${table}`);
      }

      const makeBuilder = (
        op: "select" | "insert" | "update",
        payload?: Record<string, unknown>,
        selectCols = "*",
        selectOpts?: { count?: "exact"; head?: boolean },
      ) => {
        const filters: Filter[] = [];
        let returningCols: string | null = op === "select" ? selectCols : null;

        const execute = (): { data: unknown; count?: number | null; error: { code?: string; message: string } | null } => {
          if (op === "select") {
            const found = rows.filter((r) => matches(r, filters));
            if (selectOpts?.head) {
              return { data: null, count: found.length, error: null };
            }
            return {
              data: found.map((r) => pick(r, selectCols)),
              count: selectOpts?.count === "exact" ? found.length : null,
              error: null,
            };
          }

          if (op === "insert") {
            const p = payload!;
            const duplicate = rows.some(
              (r) => r.webinar_slug === p.webinar_slug && r.email === p.email,
            );
            if (duplicate) {
              return { data: null, error: { code: "23505", message: "duplicate key value" } };
            }
            const stamp = now().toISOString();
            const id = `reg-${++seq}`;
            const created: StoredRow = {
              id,
              webinar_slug: String(p.webinar_slug),
              first_name: String(p.first_name),
              email: String(p.email),
              utm_source: (p.utm_source as string | null) ?? null,
              utm_medium: (p.utm_medium as string | null) ?? null,
              utm_campaign: (p.utm_campaign as string | null) ?? null,
              utm_content: (p.utm_content as string | null) ?? null,
              utm_term: (p.utm_term as string | null) ?? null,
              referrer: (p.referrer as string | null) ?? null,
              flagged: Boolean(p.flagged),
              watch_token: (p.watch_token as string) ?? fakeWatchToken(`${id}:${p.email}`),
              confirmation_sent_at: (p.confirmation_sent_at as string | null) ?? null,
              created_at: stamp,
              updated_at: (p.updated_at as string) ?? stamp,
            };
            rows.push(created);
            return {
              data: returningCols ? [pick(created, returningCols)] : null,
              error: null,
            };
          }

          // op === "update"
          const p = payload!;
          const updatedRows: StoredRow[] = [];
          for (const row of rows) {
            if (!matches(row, filters)) continue;
            Object.assign(row, p);
            updatedRows.push(row);
          }
          return {
            data: returningCols ? updatedRows.map((r) => pick(r, returningCols!)) : null,
            error: null,
          };
        };

        const builder = {
          eq(col: keyof StoredRow, val: unknown) {
            filters.push({ kind: "eq", col, val });
            return builder;
          },
          is(col: keyof StoredRow, val: null) {
            filters.push({ kind: "is", col, val });
            return builder;
          },
          gte(col: keyof StoredRow, val: string) {
            filters.push({ kind: "gte", col, val });
            return builder;
          },
          lte(col: keyof StoredRow, val: string) {
            filters.push({ kind: "lte", col, val });
            return builder;
          },
          select(cols: string) {
            returningCols = cols;
            return builder;
          },
          async maybeSingle() {
            const res = execute();
            if (res.error) return { data: null, error: res.error };
            const list = Array.isArray(res.data) ? res.data : [];
            return { data: list[0] ?? null, error: null };
          },
          async single() {
            const res = execute();
            if (res.error) return { data: null, error: res.error };
            const list = Array.isArray(res.data) ? res.data : [];
            if (list.length !== 1) {
              return { data: null, error: { code: "PGRST116", message: "expected single row" } };
            }
            return { data: list[0], error: null };
          },
          then<TResult1 = unknown, TResult2 = never>(
            onfulfilled?: ((value: ReturnType<typeof execute>) => TResult1 | PromiseLike<TResult1>) | null,
            onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
          ) {
            return Promise.resolve(execute()).then(onfulfilled, onrejected);
          },
        };
        return builder;
      };

      return {
        select(cols: string, opts?: { count?: "exact"; head?: boolean }) {
          return makeBuilder("select", undefined, cols, opts);
        },
        insert(row: Record<string, unknown>) {
          return makeBuilder("insert", row);
        },
        update(patch: Record<string, unknown>) {
          return makeBuilder("update", patch);
        },
      };
    },
  };

  return {
    db: client as unknown as SupabaseClient,
    rows,
    find(email: string, slug = "second-paycheck") {
      return rows.find((r) => r.webinar_slug === slug && r.email === email);
    },
  };
}

const BASE_PUBLIC_FIELDS = {
  watchPath: "/webinar/watch",
  registrationOpen: true,
  googleTagId: null,
  metaPixelId: null,
};

const NULL_TIME_CONFIG: WebinarConfig = {
  slug: "second-paycheck",
  title: 'The "Second Paycheck" Protocol',
  dateLabel: "Wednesday, December 16",
  startsAtIso: null,
  timeLabel: null,
  durationMinutes: 90,
  ...BASE_PUBLIC_FIELDS,
};

const SET_TIME_CONFIG: WebinarConfig = {
  slug: "second-paycheck",
  title: 'The "Second Paycheck" Protocol',
  dateLabel: "Wednesday, December 16",
  startsAtIso: "2026-12-16T17:00:00Z",
  timeLabel: "12:00 PM Eastern",
  durationMinutes: 90,
  ...BASE_PUBLIC_FIELDS,
};

const SAMPLE_TOKEN = "b".repeat(64);

const hoisted = vi.hoisted(() => ({
  originAllowed: true,
  adminClient: null as SupabaseClient | null,
}));

vi.mock("@/lib/chatAdmin", () => ({
  createChatAdminClient: () => hoisted.adminClient,
  requestOriginAllowed: () => hoisted.originAllowed,
}));

import { POST } from "@/app/api/webinar/register/route";

type ResendPayload = {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
  tags: { name: string; value: string }[];
};

let fake: ReturnType<typeof createFakeSupabase>;
let outbox: ResendPayload[];
let resendStatus = 200;
let clock: Date;

function postRequest(body: string | object, ip = "203.0.113.10") {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  return POST(
    new NextRequest("https://chat.robbooker.com/api/webinar/register", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": ip,
      },
      body: raw,
    }),
  );
}

beforeEach(() => {
  // The routes read the real clock, and the briefing closes on Jan 3, 2027 (closesAtIso): from then
  // on they answer "closed". These tests are about the open briefing, so the date is pinned inside it
  // (only Date is faked; timers still run). The close itself is covered in webinarBriefingClose.test.ts.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-20T15:00:00Z") });
  clock = new Date("2026-12-12T15:00:00Z");
  fake = createFakeSupabase(() => clock);
  hoisted.adminClient = fake.db;
  hoisted.originAllowed = true;
  defaultWebinarRateLimiter.reset();
  outbox = [];
  resendStatus = 200;

  process.env.RESEND_API_KEY = "re_synthetic_webinar_test_key";
  process.env.MEMBERS_FROM_EMAIL = "Rob Booker <webinar@example.test>";
  process.env.MEMBERS_CHAT_URL = "https://chat.robbooker.com";

  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).startsWith("https://api.resend.com/")) {
      if (resendStatus !== 200) return new Response("{}", { status: resendStatus });
      outbox.push(JSON.parse(String(init?.body)) as ResendPayload);
      return new Response(JSON.stringify({ id: "email_webinar_test" }), { status: 200 });
    }
    throw new Error(`Unexpected network fetch in test: ${String(url)}`);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  SECOND_PAYCHECK_WEBINAR.registrationOpen = true;
});

describe("first name & tracking helpers", () => {
  it("accepts valid Unicode names and collapses inner spaces, while rejecting newlines, control chars, <, URLs, and NUL", () => {
    expect(parseWebinarFirstName("  José   O’Connor  ")).toBe("José O’Connor");
    expect(parseWebinarFirstName("Jean-Luc")).toBe("Jean-Luc");
    expect(parseWebinarFirstName("J. R.")).toBe("J. R.");
    expect(parseWebinarFirstName("e\u0301lise")).toBe("e\u0301lise");

    for (const bad of [
      "",
      "   ",
      "A".repeat(61),
      "Rob\nBooker",
      "Rob\rBooker",
      "Rob\tBooker",
      "Rob\u0007",
      "Rob\u0000",
      "<b>Rob</b>",
      "https://evil.com",
      "www.evil.com",
      "evil.com",
      "Rob123",
      "...",
      `Rob\uD800`,
    ]) {
      expect(parseWebinarFirstName(bad)).toBeNull();
    }
  });

  it("trims by Unicode code points and strips lone surrogates and control chars", () => {
    const emojis = "🎯".repeat(205);
    const trimmed = sanitizeCodePoints(emojis, 200);
    expect(Array.from(trimmed)).toHaveLength(200);

    expect(sanitizeCodePoints("  hello\u0000\u001b\uD800world\uDFFF  ", 200)).toBe("helloworld");
  });

  it("strips query string and hash from referrer and rejects non-http(s) URLs", () => {
    expect(sanitizeReferrer("https://example.com/posts/webinar?token=secret&fbclid=123#top")).toBe(
      "https://example.com/posts/webinar",
    );
    expect(sanitizeReferrer("http://news.example.org/")).toBe("http://news.example.org/");
    expect(sanitizeReferrer("javascript:alert(1)")).toBeNull();
    expect(sanitizeReferrer("not-a-url")).toBeNull();
  });

  it("HTML-escapes all values in the confirmation email for both null and set times", () => {
    const nullMail = buildWebinarConfirmationEmail(
      "<script>alert('x')</script>",
      NULL_TIME_CONFIG,
      SAMPLE_TOKEN,
      () => "https://chat.robbooker.com",
      new Date("2026-12-12T15:00:00Z"),
    );
    expect(nullMail.subject).toBe('You\'re registered: The "Second Paycheck" Protocol');
    expect(nullMail.text).toContain("Time: Time to be announced");
    expect(nullMail.text).toContain(`https://chat.robbooker.com/webinar/w/${SAMPLE_TOKEN}`);
    expect(nullMail.html).toContain("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;");
    expect(nullMail.html).not.toContain("<script>");

    const setMail = buildWebinarConfirmationEmail(
      'Rob & "Friends"',
      SET_TIME_CONFIG,
      SAMPLE_TOKEN,
      () => "https://chat.robbooker.com",
      new Date("2026-12-12T15:00:00Z"),
    );
    expect(setMail.text).toContain("Time: 12:00 PM Eastern");
    expect(setMail.text).toContain("It opens Wednesday, December 16 at 12:00 PM Eastern.");
    expect(setMail.html).toContain("Hi Rob &amp; &quot;Friends&quot;,");
    expect(setMail.html).toContain("12:00 PM Eastern");
    expect(setMail.html).toContain(`https://chat.robbooker.com/webinar/w/${SAMPLE_TOKEN}`);
  });
});

describe("POST /api/webinar/register (against fake Supabase client & real store)", () => {
  it("returns 403 when origin is blocked and 503 when admin client is unavailable", async () => {
    hoisted.originAllowed = false;
    const blocked = await postRequest({ firstName: "Alice", email: "alice@example.test" });
    expect(blocked.status).toBe(403);
    expect(blocked.headers.get("cache-control")).toBe("no-store");
    expect(await blocked.json()).toMatchObject({ ok: false, error: "origin_not_allowed" });

    hoisted.originAllowed = true;
    hoisted.adminClient = null;
    const unavailable = await postRequest({ firstName: "Alice", email: "alice@example.test" });
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("cache-control")).toBe("no-store");
    expect(await unavailable.json()).toMatchObject({ ok: false, error: "unavailable" });
  });

  it("rejects bad JSON, non-object bodies, invalid names, and bad email with 400", async () => {
    const badJson = await postRequest("{not-valid-json");
    expect(badJson.status).toBe(400);
    expect(badJson.headers.get("cache-control")).toBe("no-store");

    const arrayBody = await postRequest(["Alice", "alice@example.test"]);
    expect(arrayBody.status).toBe(400);
    expect(await arrayBody.json()).toMatchObject({ ok: false, error: "invalid_body" });

    for (const badName of ["   ", "A".repeat(61), "Rob\nBooker", "Rob\u0007", "<b>Rob</b>", "https://x.test", "Rob\u0000"]) {
      const res = await postRequest({ firstName: badName, email: "alice@example.test" });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        ok: false,
        error: "invalid_first_name",
        message: "Please enter your first name.",
      });
    }

    const badEmail = await postRequest({ firstName: "Alice", email: "not-an-email" });
    expect(badEmail.status).toBe(400);
    expect(await badEmail.json()).toEqual({
      ok: false,
      error: "invalid_email",
      message: "Please enter a valid email address.",
    });

    expect(fake.rows).toHaveLength(0);
    expect(outbox).toHaveLength(0);
  });

  it("stores flagged=true for a new email, writes nothing for an existing row on flagged submit, and unflags on a clean retry", async () => {
    // 1. Flagged submission for a new email -> stores flagged=true, skips email, sets no cookie.
    const flaggedNew = await postRequest({
      firstName: "Spam Bot",
      email: "bot@example.test",
      wb_hp: "Acme Corp",
    });
    expect(flaggedNew.status).toBe(200);
    expect(flaggedNew.headers.get("cache-control")).toBe("no-store");
    expect(flaggedNew.headers.get("set-cookie")).toBeNull();
    const flaggedBody = await flaggedNew.json();
    expect(flaggedBody).toEqual({
      ok: true,
      emailed: false,
      watchPath: "/webinar/watch",
      onDemand: expect.any(Boolean),
    });

    const flaggedRow = fake.find("bot@example.test")!;
    expect(flaggedRow.flagged).toBe(true);
    expect(flaggedRow.confirmation_sent_at).toBeNull();
    expect(JSON.stringify(flaggedBody)).not.toContain(flaggedRow.watch_token);
    expect(outbox).toHaveLength(0);

    // 2. Clean submission for that existing flagged row -> clears flag, updates name, sends email, sets cookie.
    clock = new Date("2026-12-12T15:02:00Z");
    const cleanRetry = await postRequest({
      firstName: "Real Human",
      email: "bot@example.test",
    });
    expect(cleanRetry.status).toBe(200);
    expect(await cleanRetry.json()).toEqual({
      ok: true,
      emailed: true,
      watchPath: "/webinar/watch",
      onDemand: expect.any(Boolean),
    });
    expect(cleanRetry.headers.get("set-cookie")).toContain(
      `${WATCH_COOKIE_NAME}=${flaggedRow.watch_token}`,
    );
    expect(flaggedRow.flagged).toBe(false);
    expect(flaggedRow.first_name).toBe("Real Human");
    expect(flaggedRow.confirmation_sent_at).toBeTruthy();
    expect(outbox).toHaveLength(1);

    // 3. Flagged submission for an email that already has a row -> writes NOTHING at all (cannot lock out registrant).
    const snapshot = { ...flaggedRow };
    clock = new Date("2026-12-12T15:05:00Z");
    const attack = await postRequest({
      firstName: "Attacker",
      email: "bot@example.test",
      wb_hp: "filled",
    });
    expect(attack.status).toBe(200);
    expect(attack.headers.get("set-cookie")).toBeNull();
    expect(await attack.json()).toEqual({
      ok: true,
      emailed: false,
      watchPath: "/webinar/watch",
      onDemand: expect.any(Boolean),
    });
    expect(fake.find("bot@example.test")).toEqual(snapshot);
    expect(outbox).toHaveLength(1);
  });

  it("registers once, sets wb_watch cookie without exposing token in JSON, preserves first-touch tracking, and returns identical shape on repeat", async () => {
    const first = await postRequest({
      firstName: "  Alice   Marie ",
      email: "Alice@Example.TEST",
      utm_source: "newsletter",
      utm_campaign: "dec-webinar",
      referrer: "https://robbooker.com/posts/launch?secret=1#bio",
    });
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const firstBody = await first.json();

    const firstRow = fake.find("alice@example.test")!;
    expect(firstBody).toEqual({
      ok: true,
      emailed: true,
      watchPath: "/webinar/watch",
      onDemand: expect.any(Boolean),
    });
    expect(JSON.stringify(firstBody)).not.toContain(firstRow.watch_token);

    const firstCookie = first.headers.get("set-cookie") ?? "";
    expect(firstCookie).toContain(`${WATCH_COOKIE_NAME}=${firstRow.watch_token}`);
    expect(firstCookie).toMatch(/HttpOnly/i);
    expect(firstCookie).toMatch(/SameSite=lax/i);
    expect(firstCookie).toMatch(/Path=\//i);
    expect(firstCookie).toContain("Max-Age=5184000");

    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({
      to: ["alice@example.test"],
      subject: 'You\'re registered: The "Second Paycheck" Protocol',
    });
    expect(outbox[0].text).toContain("Hi Alice Marie,");
    expect(outbox[0].text).toContain(
      `Open your briefing page: https://chat.robbooker.com/webinar/w/${firstRow.watch_token}`,
    );

    const originalCreatedAt = firstRow.created_at;
    expect(firstRow.confirmation_sent_at).toBeTruthy();
    expect(firstRow.utm_source).toBe("newsletter");
    expect(firstRow.utm_medium).toBeNull();
    expect(firstRow.referrer).toBe("https://robbooker.com/posts/launch");

    // Repeat registration with nulls for existing tracking + a new value for previously-null utm_medium.
    clock = new Date("2026-12-12T15:05:00Z");
    const repeat = await postRequest({
      firstName: "Alicia",
      email: "alice@example.test",
      utm_medium: "email",
    });
    expect(repeat.status).toBe(200);
    const repeatBody = await repeat.json();
    expect(repeatBody).toEqual(firstBody);
    expect(Object.keys(repeatBody).sort()).toEqual(Object.keys(firstBody).sort());
    expect(repeat.headers.get("set-cookie")).toContain(`${WATCH_COOKIE_NAME}=${firstRow.watch_token}`);
    expect(JSON.stringify(repeatBody)).not.toContain(firstRow.watch_token);
    expect(outbox).toHaveLength(1);

    const updatedRow = fake.find("alice@example.test")!;
    expect(updatedRow.first_name).toBe("Alicia");
    expect(updatedRow.created_at).toBe(originalCreatedAt);
    expect(updatedRow.utm_source).toBe("newsletter");
    expect(updatedRow.utm_campaign).toBe("dec-webinar");
    expect(updatedRow.referrer).toBe("https://robbooker.com/posts/launch");
    expect(updatedRow.utm_medium).toBe("email");
  });

  it("reports onDemand=false before premiere and onDemand=true at/after premiere", async () => {
    const store = supabaseWebinarRegistrationStore(fake.db, () => clock);
    const limiter = createWebinarRateLimiter({ now: () => clock.getTime() });

    const before = await registerForWebinar(
      { firstName: "Early", email: "early@example.test" },
      "198.51.100.1",
      {
        config: SET_TIME_CONFIG,
        store,
        rateLimiter: limiter,
        mailer: async () => ({ ok: true }),
        now: () => new Date("2026-12-16T16:59:59Z"),
      },
    );
    expect(before.status).toBe(200);
    if (before.status === 200) {
      expect(before.body).toEqual({
        ok: true,
        emailed: true,
        watchPath: "/webinar/watch",
        onDemand: false,
      });
      expect(before.watchToken).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(before.body)).not.toContain(before.watchToken!);
    }

    const after = await registerForWebinar(
      { firstName: "OnTime", email: "ontime@example.test" },
      "198.51.100.2",
      {
        config: SET_TIME_CONFIG,
        store,
        rateLimiter: limiter,
        mailer: async () => ({ ok: true }),
        now: () => new Date("2026-12-16T17:00:00Z"),
      },
    );
    expect(after.status).toBe(200);
    if (after.status === 200) {
      expect(after.body).toEqual({
        ok: true,
        emailed: true,
        watchPath: "/webinar/watch",
        onDemand: true,
      });
      expect(after.watchToken).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("resets confirmation_sent_at on Resend failure and retries on the next registration", async () => {
    resendStatus = 500;
    const first = await postRequest({ firstName: "Bob", email: "bob@example.test" });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ ok: true, emailed: false, watchPath: "/webinar/watch" });
    expect(fake.find("bob@example.test")?.confirmation_sent_at).toBeNull();
    expect(outbox).toHaveLength(0);

    // Resend recovers; repeat registration retries sending.
    resendStatus = 200;
    const retry = await postRequest({ firstName: "Bob", email: "bob@example.test" });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ ok: true, emailed: true, watchPath: "/webinar/watch" });
    expect(fake.find("bob@example.test")?.confirmation_sent_at).toBeTruthy();
    expect(outbox).toHaveLength(1);
  });

  it("returns ok with emailed:false when Resend env vars are missing", async () => {
    delete process.env.RESEND_API_KEY;
    const res = await postRequest({ firstName: "NoEnv", email: "noenv@example.test" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, emailed: false, watchPath: "/webinar/watch" });
    expect(fake.find("noenv@example.test")?.confirmation_sent_at).toBeNull();
    expect(outbox).toHaveLength(0);
  });

  it("enforces atomic claim-then-send so a second concurrent claim returns false", async () => {
    const store = supabaseWebinarRegistrationStore(fake.db, () => clock);
    const saved = await store.upsertRegistration({
      webinarSlug: "second-paycheck",
      firstName: "Grace",
      email: "grace@example.test",
      flagged: false,
      utm_source: null,
      utm_medium: null,
      utm_campaign: null,
      utm_content: null,
      utm_term: null,
      referrer: null,
    });

    const firstClaim = await store.claimConfirmationSend(saved.id, clock.toISOString());
    const secondClaim = await store.claimConfirmationSend(saved.id, clock.toISOString());
    expect(firstClaim).toBe(true);
    expect(secondClaim).toBe(false);

    await store.releaseConfirmationClaim(saved.id);
    const claimAfterRelease = await store.claimConfirmationSend(saved.id, clock.toISOString());
    expect(claimAfterRelease).toBe(true);
  });

  it("enforces the durable hourly cap of 500 confirmation emails in the store", async () => {
    const store = supabaseWebinarRegistrationStore(fake.db, () => clock);
    const limiter = createWebinarRateLimiter({ ipLimit: 1000, emailLimit: 1000, now: () => clock.getTime() });
    const recentSentAt = new Date(clock.getTime() - 10 * 60 * 1000).toISOString();
    const oldSentAt = new Date(clock.getTime() - 90 * 60 * 1000).toISOString();

    for (let i = 0; i < 499; i++) {
      fake.rows.push({
        id: `seed-${i}`,
        webinar_slug: "second-paycheck",
        first_name: "Seed",
        email: `seed${i}@example.test`,
        utm_source: null,
        utm_medium: null,
        utm_campaign: null,
        utm_content: null,
        utm_term: null,
        referrer: null,
        flagged: false,
        watch_token: fakeWatchToken(`seed-${i}`),
        confirmation_sent_at: recentSentAt,
        created_at: recentSentAt,
        updated_at: recentSentAt,
      });
    }
    for (let i = 0; i < 5; i++) {
      fake.rows.push({
        id: `old-${i}`,
        webinar_slug: "second-paycheck",
        first_name: "Old",
        email: `old${i}@example.test`,
        utm_source: null,
        utm_medium: null,
        utm_campaign: null,
        utm_content: null,
        utm_term: null,
        referrer: null,
        flagged: false,
        watch_token: fakeWatchToken(`old-${i}`),
        confirmation_sent_at: oldSentAt,
        created_at: oldSentAt,
        updated_at: oldSentAt,
      });
    }

    const mailer = vi.fn(async () => ({ ok: true }));
    const fiveHundredth = await registerForWebinar(
      { firstName: "Allowed", email: "allowed@example.test" },
      "198.51.100.1",
      { config: SET_TIME_CONFIG, store, rateLimiter: limiter, mailer, now: () => clock },
    );
    expect(fiveHundredth).toMatchObject({
      status: 200,
      body: { ok: true, emailed: true, watchPath: "/webinar/watch", onDemand: false },
    });
    expect(mailer).toHaveBeenCalledTimes(1);

    const capped = await registerForWebinar(
      { firstName: "Capped", email: "capped@example.test" },
      "198.51.100.2",
      { config: SET_TIME_CONFIG, store, rateLimiter: limiter, mailer, now: () => clock },
    );
    expect(capped).toMatchObject({
      status: 200,
      body: { ok: true, emailed: false, watchPath: "/webinar/watch", onDemand: false },
    });
    expect(mailer).toHaveBeenCalledTimes(1);
    expect(fake.find("capped@example.test")).toBeDefined();
    expect(fake.find("capped@example.test")?.confirmation_sent_at).toBeNull();
  });

  it("rate limits per IP, per email, and bounds in-memory map keys by evicting oldest", async () => {
    for (let i = 1; i <= 5; i++) {
      const res = await postRequest(
        { firstName: "Alex", email: `user${i}@example.test` },
        "198.51.100.7",
      );
      expect(res.status).toBe(200);
    }

    const sixth = await postRequest(
      { firstName: "Alex", email: "user6@example.test" },
      "198.51.100.7",
    );
    expect(sixth.status).toBe(429);
    expect(sixth.headers.get("cache-control")).toBe("no-store");
    expect(await sixth.json()).toEqual({
      ok: false,
      error: "rate_limited",
      message: "Too many tries. Please wait a minute and try again.",
    });

    const bounded = createWebinarRateLimiter({ maxKeys: 4, now: () => clock.getTime() });
    for (let i = 0; i < 10; i++) {
      bounded.checkAndConsume(`10.0.0.${i}`, `u${i}@example.test`);
    }
    expect(bounded.size()).toBeLessThanOrEqual(4);
  });

  it("returns 409 when registration is closed", async () => {
    SECOND_PAYCHECK_WEBINAR.registrationOpen = false;
    const res = await postRequest({ firstName: "Dana", email: "dana@example.test" });
    expect(res.status).toBe(409);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      ok: false,
      error: "registration_closed",
      message: "Registration is closed.",
    });
    expect(fake.rows).toHaveLength(0);
  });

  it("handles null-time config in email sending without relying on default config", async () => {
    const store = supabaseWebinarRegistrationStore(fake.db, () => clock);
    const limiter = createWebinarRateLimiter({ now: () => clock.getTime() });
    const sent: { text: string }[] = [];
    const reply = await registerForWebinar(
      { firstName: "Sam", email: "sam@example.test" },
      "198.51.100.55",
      {
        config: NULL_TIME_CONFIG,
        store,
        rateLimiter: limiter,
        mailer: async (mail) => {
          sent.push({ text: mail.text });
          return { ok: true };
        },
        now: () => clock,
      },
    );
    expect(reply).toMatchObject({
      status: 200,
      body: { ok: true, emailed: true, watchPath: "/webinar/watch", onDemand: false },
    });
    expect(sent[0].text).toContain("Time: Time to be announced");
  });

  it("resends confirmation after 10+ minutes with same token and fresh date/time, skips inside 10 minutes, and returns identical reply body", async () => {
    const store = supabaseWebinarRegistrationStore(fake.db, () => clock);
    const limiter = createWebinarRateLimiter({ now: () => clock.getTime() });
    const sent: { to: string; subject: string; text: string; html: string }[] = [];
    const mailer = vi.fn(async (mail: { to: string; subject: string; text: string; html: string }) => {
      sent.push(mail);
      return { ok: true as const };
    });

    const first = await registerForWebinar(
      { firstName: "Alice", email: "alice@example.test" },
      "198.51.100.10",
      {
        config: SET_TIME_CONFIG,
        store,
        rateLimiter: limiter,
        mailer,
        siteUrl: () => "https://chat.robbooker.com",
        now: () => clock,
      },
    );
    expect(first.status).toBe(200);
    expect(sent).toHaveLength(1);
    const rowAfterFirst = fake.find("alice@example.test")!;
    const originalToken = rowAfterFirst.watch_token;
    const originalSentAt = rowAfterFirst.confirmation_sent_at;
    expect(originalSentAt).toBe("2026-12-12T15:00:00.000Z");

    // Repeat inside 10 minutes (9m 59s later): sends nothing, identical reply body.
    clock = new Date("2026-12-12T15:09:59Z");
    const insideCooldown = await registerForWebinar(
      { firstName: "Alice", email: "alice@example.test" },
      "198.51.100.10",
      {
        config: SET_TIME_CONFIG,
        store,
        rateLimiter: limiter,
        mailer,
        siteUrl: () => "https://chat.robbooker.com",
        now: () => clock,
      },
    );
    expect(insideCooldown.status).toBe(200);
    expect(insideCooldown.body).toEqual(first.body);
    expect(Object.keys(insideCooldown.body).sort()).toEqual(Object.keys(first.body).sort());
    expect(sent).toHaveLength(1);
    expect(fake.find("alice@example.test")?.confirmation_sent_at).toBe(originalSentAt);

    // Repeat at 10+ minutes with updated date/time in config: sends once more with same token and unchanged subject.
    clock = new Date("2026-12-12T15:10:00Z");
    const updatedConfig: WebinarConfig = {
      ...SET_TIME_CONFIG,
      dateLabel: "Thursday, December 17",
      timeLabel: "2:00 PM Eastern",
    };
    const afterCooldown = await registerForWebinar(
      { firstName: "Alice", email: "alice@example.test" },
      "198.51.100.10",
      {
        config: updatedConfig,
        store,
        rateLimiter: limiter,
        mailer,
        siteUrl: () => "https://chat.robbooker.com",
        now: () => clock,
      },
    );
    expect(afterCooldown.status).toBe(200);
    expect(afterCooldown.body).toEqual(first.body);
    expect(afterCooldown.body).toEqual(insideCooldown.body);
    expect(Object.keys(afterCooldown.body).sort()).toEqual(Object.keys(first.body).sort());
    expect(JSON.stringify(afterCooldown.body)).not.toContain(originalToken);
    expect(sent).toHaveLength(2);
    expect(sent[1].subject).toBe(sent[0].subject);
    expect(sent[1].text).toContain(`https://chat.robbooker.com/webinar/w/${originalToken}`);
    expect(sent[1].html).toContain(`https://chat.robbooker.com/webinar/w/${originalToken}`);
    expect(sent[1].text).toContain("Date: Thursday, December 17");
    expect(sent[1].text).toContain("Time: 2:00 PM Eastern");
    expect(fake.find("alice@example.test")?.watch_token).toBe(originalToken);
    expect(fake.find("alice@example.test")?.confirmation_sent_at).toBe("2026-12-12T15:10:00.000Z");

    // Another repeat 5 minutes after the re-send is blocked by the new cooldown.
    clock = new Date("2026-12-12T15:15:00Z");
    const insideSecondCooldown = await registerForWebinar(
      { firstName: "Alice", email: "alice@example.test" },
      "198.51.100.10",
      {
        config: updatedConfig,
        store,
        rateLimiter: limiter,
        mailer,
        siteUrl: () => "https://chat.robbooker.com",
        now: () => clock,
      },
    );
    expect(insideSecondCooldown.status).toBe(200);
    expect(insideSecondCooldown.body).toEqual(first.body);
    expect(sent).toHaveLength(2);
  });

  it("sends exactly one email when two repeat registrations arrive simultaneously after 10+ minutes", async () => {
    const baseStore = supabaseWebinarRegistrationStore(fake.db, () => clock);
    const limiter = createWebinarRateLimiter({ now: () => clock.getTime() });
    const mailer = vi.fn(async () => ({ ok: true as const }));

    const first = await registerForWebinar(
      { firstName: "Grace", email: "grace@example.test" },
      "198.51.100.20",
      { config: SET_TIME_CONFIG, store: baseStore, rateLimiter: limiter, mailer, now: () => clock },
    );
    expect(first.status).toBe(200);
    expect(mailer).toHaveBeenCalledTimes(1);

    clock = new Date("2026-12-12T15:15:00Z");
    const claimResults: boolean[] = [];
    const store = {
      ...baseStore,
      async claimConfirmationSend(
        id: string,
        claimedAtIso: string,
        options?: { previousSentAt: string | null; resendCutoffIso?: string },
      ) {
        const won = await baseStore.claimConfirmationSend(id, claimedAtIso, options);
        claimResults.push(won);
        return won;
      },
    };

    const [r1, r2] = await Promise.all([
      registerForWebinar(
        { firstName: "Grace", email: "grace@example.test" },
        "198.51.100.20",
        { config: SET_TIME_CONFIG, store, rateLimiter: limiter, mailer, now: () => clock },
      ),
      registerForWebinar(
        { firstName: "Grace", email: "grace@example.test" },
        "198.51.100.21",
        { config: SET_TIME_CONFIG, store, rateLimiter: limiter, mailer, now: () => clock },
      ),
    ]);

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r1.body).toEqual(first.body);
    expect(r2.body).toEqual(first.body);
    expect(claimResults.sort()).toEqual([false, true]);
    expect(mailer).toHaveBeenCalledTimes(2);
    expect(fake.find("grace@example.test")?.confirmation_sent_at).toBe("2026-12-12T15:15:00.000Z");
  });

  it("blocks a repeat re-send when the site-wide hourly cap is reached", async () => {
    const store = supabaseWebinarRegistrationStore(fake.db, () => clock);
    const limiter = createWebinarRateLimiter({ ipLimit: 1000, emailLimit: 1000, now: () => clock.getTime() });
    const mailer = vi.fn(async () => ({ ok: true as const }));

    const first = await registerForWebinar(
      { firstName: "Pat", email: "pat@example.test" },
      "198.51.100.30",
      { config: SET_TIME_CONFIG, store, rateLimiter: limiter, mailer, now: () => clock },
    );
    expect(first.status).toBe(200);
    expect(mailer).toHaveBeenCalledTimes(1);
    const originalSentAt = fake.find("pat@example.test")!.confirmation_sent_at;

    // Move 2 hours forward and fill the current hour with 500 confirmation sends.
    clock = new Date("2026-12-12T17:00:00Z");
    const recentSentAt = new Date(clock.getTime() - 15 * 60 * 1000).toISOString();
    for (let i = 0; i < 500; i++) {
      fake.rows.push({
        id: `cap-seed-${i}`,
        webinar_slug: "second-paycheck",
        first_name: "Seed",
        email: `capseed${i}@example.test`,
        utm_source: null,
        utm_medium: null,
        utm_campaign: null,
        utm_content: null,
        utm_term: null,
        referrer: null,
        flagged: false,
        watch_token: fakeWatchToken(`cap-seed-${i}`),
        confirmation_sent_at: recentSentAt,
        created_at: recentSentAt,
        updated_at: recentSentAt,
      });
    }

    const cappedRepeat = await registerForWebinar(
      { firstName: "Pat", email: "pat@example.test" },
      "198.51.100.30",
      { config: SET_TIME_CONFIG, store, rateLimiter: limiter, mailer, now: () => clock },
    );
    expect(cappedRepeat).toMatchObject({
      status: 200,
      body: { ok: true, emailed: false, watchPath: "/webinar/watch", onDemand: false },
    });
    expect(mailer).toHaveBeenCalledTimes(1);
    expect(fake.find("pat@example.test")?.confirmation_sent_at).toBe(originalSentAt);
  });

  it("restores the earlier confirmation_sent_at timestamp (not null) when a repeat send fails", async () => {
    const store = supabaseWebinarRegistrationStore(fake.db, () => clock);
    const limiter = createWebinarRateLimiter({ now: () => clock.getTime() });
    let shouldFail = false;
    const mailer = vi.fn(async () => ({ ok: !shouldFail }));

    const first = await registerForWebinar(
      { firstName: "Bob", email: "bob@example.test" },
      "198.51.100.40",
      { config: SET_TIME_CONFIG, store, rateLimiter: limiter, mailer, now: () => clock },
    );
    expect(first.status).toBe(200);
    const originalSentAt = fake.find("bob@example.test")!.confirmation_sent_at;
    expect(originalSentAt).toBe("2026-12-12T15:00:00.000Z");

    // Repeat after 15 minutes fails to send -> restores originalSentAt, not null.
    clock = new Date("2026-12-12T15:15:00Z");
    shouldFail = true;
    const failedRepeat = await registerForWebinar(
      { firstName: "Bob", email: "bob@example.test" },
      "198.51.100.40",
      { config: SET_TIME_CONFIG, store, rateLimiter: limiter, mailer, now: () => clock },
    );
    expect(failedRepeat).toMatchObject({
      status: 200,
      body: { ok: true, emailed: false, watchPath: "/webinar/watch", onDemand: false },
    });
    expect(fake.find("bob@example.test")?.confirmation_sent_at).toBe(originalSentAt);

    // Mailer recovers 1 minute later -> retry succeeds because originalSentAt is >10m old.
    clock = new Date("2026-12-12T15:16:00Z");
    shouldFail = false;
    const recoveredRepeat = await registerForWebinar(
      { firstName: "Bob", email: "bob@example.test" },
      "198.51.100.40",
      { config: SET_TIME_CONFIG, store, rateLimiter: limiter, mailer, now: () => clock },
    );
    expect(recoveredRepeat.status).toBe(200);
    expect(recoveredRepeat.body).toEqual(first.body);
    expect(fake.find("bob@example.test")?.confirmation_sent_at).toBe("2026-12-12T15:16:00.000Z");
    expect(mailer).toHaveBeenCalledTimes(3);
  });

  it("never resends on a honeypot-flagged repeat even after 10+ minutes", async () => {
    const store = supabaseWebinarRegistrationStore(fake.db, () => clock);
    const limiter = createWebinarRateLimiter({ now: () => clock.getTime() });
    const mailer = vi.fn(async () => ({ ok: true as const }));

    const first = await registerForWebinar(
      { firstName: "Dana", email: "dana@example.test" },
      "198.51.100.50",
      { config: SET_TIME_CONFIG, store, rateLimiter: limiter, mailer, now: () => clock },
    );
    expect(first.status).toBe(200);
    expect(mailer).toHaveBeenCalledTimes(1);
    const snapshot = { ...fake.find("dana@example.test")! };

    clock = new Date("2026-12-12T15:20:00Z");
    const flaggedRepeat = await registerForWebinar(
      { firstName: "Bot", email: "dana@example.test", wb_hp: "spam" },
      "198.51.100.50",
      { config: SET_TIME_CONFIG, store, rateLimiter: limiter, mailer, now: () => clock },
    );
    expect(flaggedRepeat).toEqual({
      status: 200,
      body: { ok: true, emailed: false, watchPath: "/webinar/watch", onDemand: false },
    });
    expect(mailer).toHaveBeenCalledTimes(1);
    expect(fake.find("dana@example.test")).toEqual(snapshot);
  });
});
