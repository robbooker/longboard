import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { memoryTvDb } from "./tvSubscribeMemoryStore";

// Never reach Resend: the routes' default mailer is replaced by this fake. after() is collected
// here, so a test can see the answer go before the email does.
const { fakeResend, admin, memory, deferred } = vi.hoisted(() => ({
  fakeResend: vi.fn(async (_mail: unknown) => ({ ok: true })),
  admin: vi.fn(),
  memory: { current: null as null | ReturnType<typeof import("./tvSubscribeMemoryStore").memoryTvDb> },
  deferred: [] as Array<() => Promise<void>>,
}));
vi.mock("next/server", async (real) => ({
  ...(await real<typeof import("next/server")>()),
  after: (task: () => Promise<void>) => deferred.push(task),
}));
vi.mock("@/lib/members/welcome", async (real) => ({
  ...(await real<typeof import("@/lib/members/welcome")>()),
  resendMailer: fakeResend,
}));
vi.mock("@/lib/chatAdmin", async (real) => ({
  ...(await real<typeof import("@/lib/chatAdmin")>()),
  createChatAdminClient: admin,
}));
vi.mock("@/lib/tv/subscribe", async (real) => ({
  ...(await real<typeof import("@/lib/tv/subscribe")>()),
  supabaseTvSubscriberStore: () => memory.current?.store,
}));

import type { Mail } from "@/lib/members/welcome";
import { DEFAULT_REPLY_TO, senderWithName } from "@/lib/members/welcome";
import { TV_EPISODES } from "@/content/tv/financialTomfoolery";
import { tvEpisodeBySlug } from "@/lib/tv/episodes";
import { buildTvNewEpisodeEmail, sendTvNewEpisode, tvEpisodeIdempotencyKey, tvNewEpisodeSubject, tvStuckSendsResetSql } from "@/lib/tv/newEpisodeEmail";
import {
  buildTvConfirmEmail,
  confirmTvSubscription,
  newTvConfirmToken,
  subscribeToTv,
  TV_CONFIRM_DAILY_LIMIT,
  TV_CONFIRM_RESEND_COOLDOWN_MS,
  TV_CONFIRM_TTL_MS,
  TV_SUBSCRIBE_OK,
  tvMailSite,
  tvSubscribeLimiter,
  tvTokenHash,
  tvUnsubscribeSecret,
  tvUnsubscribeToken,
  unsubscribeFromTv,
  validTvToken,
} from "@/lib/tv/subscribe";
import { createWebinarRateLimiter } from "@/lib/webinar/rateLimit";
import { POST as postSubscribe } from "@/app/api/tv/subscribe/route";
import { GET as getConfirm, POST as postConfirm } from "@/app/api/tv/subscribe/confirm/route";
import { GET as getUnsubscribe, POST as postUnsubscribe } from "@/app/api/tv/subscribe/unsubscribe/route";

const SECRET = "tv-subscribe-test-secret";
const TV_SITE = { origin: "https://tv.robbooker.com", onTvHost: true };
const MINUTE = 60_000;
const ENV_KEYS = ["SUPABASE_SERVICE_ROLE_KEY", "TV_AUDIENCE", "TV_SITE_URL", "MEMBERS_CHAT_URL", "TV_UNSUBSCRIBE_SECRET", "RESEND_API_KEY", "MEMBERS_FROM_EMAIL"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

beforeEach(() => {
  fakeResend.mockReset();
  fakeResend.mockImplementation(async () => ({ ok: true }));
  admin.mockReset();
  admin.mockReturnValue({});
  tvSubscribeLimiter.reset();
  deferred.length = 0;
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.SUPABASE_SERVICE_ROLE_KEY = SECRET;
  memory.current = memoryTvDb();
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const flushDeferred = async () => {
  while (deferred.length) await deferred.shift()?.();
};

/** A fresh world: memory tables, a clock, a mail outbox, work kept for after the answer, a generous limiter. */
function world() {
  const db = memoryTvDb();
  const outbox: Mail[] = [];
  const mailer = vi.fn(async (mail: Mail) => {
    outbox.push(mail);
    return { ok: true };
  });
  const later: Array<() => Promise<void>> = [];
  let ids = 0;
  const deps = {
    store: db.store,
    mailer,
    site: TV_SITE,
    secret: SECRET,
    defer: (task: () => Promise<void>) => void later.push(task),
    limiter: createWebinarRateLimiter({ windowMs: 600_000, ipLimit: 1000, emailLimit: 1000 }),
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
  };
  const flush = async () => {
    while (later.length) await later.shift()?.();
  };
  /** A sign-up, then whatever it left for after the answer. */
  const subscribe = async (email: string, ip = "203.0.113.9", extra: Record<string, unknown> = {}) => {
    const reply = await subscribeToTv({ email, source: "home", ...extra }, ip, deps);
    await flush();
    return reply;
  };
  /** A sign-up ten minutes and a second after the last, so the cooldown is never what stops it. */
  const later11 = async (email: string) => {
    db.clock.now += TV_CONFIRM_RESEND_COOLDOWN_MS + 1000;
    return subscribe(email);
  };
  const tokenFrom = (mail: Mail) => /confirm\?t=([A-Za-z0-9_-]{43})/.exec(mail.text)?.[1] ?? "";
  const unsubTokenFrom = (mail: Mail) => /unsubscribe\?t=([A-Za-z0-9_-]{43})/.exec(mail.text)?.[1] ?? "";
  return { db, outbox, mailer, deps, later, flush, subscribe, later11, tokenFrom, unsubTokenFrom };
}

describe("sign-up validation", () => {
  it("refuses a missing body or a bad address, and lower-cases a good one", async () => {
    const w = world();
    for (const body of [null, "x", [], 5]) expect((await subscribeToTv(body, "1.2.3.4", w.deps)).status).toBe(400);
    for (const email of ["", "nope", "a@b", "a @b.com", 7, null, `${"a".repeat(320)}@x.com`]) {
      const reply = await subscribeToTv({ email }, "1.2.3.4", w.deps);
      expect(reply.status, String(email)).toBe(400);
      expect(reply.body).toMatchObject({ ok: false, error: "invalid_email", message: "Please enter a valid email address." });
    }
    expect(w.db.rows).toHaveLength(0);
    expect(await w.subscribe("  Pat@Example.COM ")).toEqual(TV_SUBSCRIBE_OK);
    expect(w.db.rows.map((r) => r.email)).toEqual(["pat@example.com"]);
    expect(w.outbox[0].to).toBe("pat@example.com");
  });

  it("keeps a known source and turns anything else into home", async () => {
    const w = world();
    await w.subscribe("a@example.com", "1.1.1.1", { source: "series" });
    await w.subscribe("b@example.com", "1.1.1.1", { source: "<script>" });
    expect(w.db.rows.map((r) => r.source)).toEqual(["series", "home"]);
  });

  it("answers a filled-in honeypot the same way, storing and sending nothing", async () => {
    const w = world();
    expect(await w.subscribe("bot@example.com", "1.1.1.1", { tv_hp: "http://spam" })).toEqual(TV_SUBSCRIBE_OK);
    expect(w.db.rows).toHaveLength(0);
    expect(w.mailer).not.toHaveBeenCalled();
  });

  it("fails closed (503) without the database or any secret", async () => {
    const w = world();
    expect((await subscribeToTv({ email: "a@example.com" }, "1.1.1.1", { ...w.deps, store: null })).status).toBe(503);
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const { secret: _unused, ...noSecret } = w.deps;
    expect((await subscribeToTv({ email: "a@example.com" }, "1.1.1.1", noSecret)).status).toBe(503);
    const broken = { ...w.deps, store: { ...w.db.store, request: async () => Promise.reject(new Error("db down")) } };
    expect((await subscribeToTv({ email: "a@example.com" }, "1.1.1.1", broken)).status).toBe(503);
  });
});

describe("rate limits", () => {
  it("allows 5 sign-ups per address and 3 per email in 10 minutes (the app's limiter)", () => {
    tvSubscribeLimiter.reset();
    for (let i = 0; i < 5; i++) expect(tvSubscribeLimiter.checkAndConsume("9.9.9.9", `p${i}@example.com`).ok).toBe(true);
    expect(tvSubscribeLimiter.checkAndConsume("9.9.9.9", "p9@example.com")).toEqual({ ok: false, scope: "ip" });
    for (let i = 0; i < 3; i++) expect(tvSubscribeLimiter.checkAndConsume(`8.8.8.${i}`, "same@example.com").ok).toBe(true);
    expect(tvSubscribeLimiter.checkAndConsume("8.8.8.99", "same@example.com")).toEqual({ ok: false, scope: "email" });
  });

  it("answers 429 with a plain message once the limit is reached", async () => {
    const w = world();
    const deps = { ...w.deps, limiter: createWebinarRateLimiter({ windowMs: 600_000, ipLimit: 2, emailLimit: 9 }) };
    await subscribeToTv({ email: "a@example.com" }, "5.5.5.5", deps);
    await subscribeToTv({ email: "b@example.com" }, "5.5.5.5", deps);
    const third = await subscribeToTv({ email: "c@example.com" }, "5.5.5.5", deps);
    expect(third.status).toBe(429);
    expect(third.body).toMatchObject({ error: "rate_limited", message: "Too many tries. Please wait a few minutes and try again." });
    expect(w.db.rows).toHaveLength(2);
  });

  it("emails a pending address again at most once per 10 minutes; only the newest link works", async () => {
    const w = world();
    await w.subscribe("pat@example.com");
    w.db.clock.now += TV_CONFIRM_RESEND_COOLDOWN_MS - 1000;
    await w.subscribe("pat@example.com");
    expect(w.outbox).toHaveLength(1);
    w.db.clock.now += 2000;
    await w.subscribe("pat@example.com");
    expect(w.outbox).toHaveLength(2);
    expect(await confirmTvSubscription(w.tokenFrom(w.outbox[0]), { store: w.db.store })).toBe("invalid");
    expect(await confirmTvSubscription(w.tokenFrom(w.outbox[1]), { store: w.db.store })).toBe("confirmed");
  });

  it(`emails one address at most ${TV_CONFIRM_DAILY_LIMIT} times in 24 hours`, async () => {
    expect(TV_CONFIRM_DAILY_LIMIT).toBe(3);
    const w = world();
    await w.subscribe("pat@example.com");
    for (let i = 0; i < 5; i++) await w.later11("pat@example.com");
    expect(w.outbox).toHaveLength(3);
    expect(w.db.confirmSends).toHaveLength(3);
    w.db.clock.now += 24 * 60 * MINUTE;
    await w.subscribe("pat@example.com");
    expect(w.outbox).toHaveLength(4);
  });

  it("counts every confirm email against the hourly cap, resends to one address included", async () => {
    const w = world();
    const deps = { ...w.deps, maxEmailsPerHour: 2 };
    const sub = async (email: string) => {
      const reply = await subscribeToTv({ email }, "1.1.1.1", deps);
      await w.flush();
      return reply;
    };
    expect(await sub("a@example.com")).toEqual(TV_SUBSCRIBE_OK);
    w.db.clock.now += 11 * MINUTE;
    expect(await sub("a@example.com")).toEqual(TV_SUBSCRIBE_OK);
    expect(await sub("b@example.com")).toEqual(TV_SUBSCRIBE_OK);
    expect(w.outbox.map((m) => m.to)).toEqual(["a@example.com", "a@example.com"]);
    w.db.clock.now += 61 * MINUTE;
    await sub("b@example.com");
    expect(w.outbox).toHaveLength(3);
  });
});

describe("no enumeration", () => {
  it("gives the same answer for new, pending, confirmed and unsubscribed addresses, limits and mail failures", async () => {
    const w = world();
    const replies = [];
    replies.push(await w.subscribe("new@example.com"));
    replies.push(await w.subscribe("new@example.com")); // pending, cooling down
    await confirmTvSubscription(w.tokenFrom(w.outbox[0]), { store: w.db.store });
    replies.push(await w.later11("new@example.com")); // confirmed: no email
    expect(w.outbox).toHaveLength(1);
    await unsubscribeFromTv(w.unsubTokenFrom(w.outbox[0]), { store: w.db.store });
    replies.push(await w.subscribe("new@example.com")); // unsubscribed: a new confirm email
    expect(w.outbox).toHaveLength(2);
    w.mailer.mockImplementationOnce(async () => ({ ok: false, error: "resend_500" }));
    replies.push(await w.subscribe("fails@example.com"));
    for (const reply of replies) expect(reply).toEqual(TV_SUBSCRIBE_OK);
  });

  it("answers before any email is sent (the email waits for after the answer)", async () => {
    const w = world();
    let release = () => {};
    w.mailer.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve({ ok: true }))));
    const reply = await subscribeToTv({ email: "pat@example.com" }, "1.1.1.1", w.deps);
    expect(reply).toEqual(TV_SUBSCRIBE_OK);
    expect(w.mailer).not.toHaveBeenCalled();
    expect(w.later).toHaveLength(1);
    const running = w.flush();
    await vi.waitFor(() => expect(w.mailer).toHaveBeenCalledTimes(1));
    release();
    await running;
    // A confirmed address leaves nothing for later.
    await confirmTvSubscription(w.tokenFrom(w.mailer.mock.calls[0][0]), { store: w.db.store });
    w.db.clock.now += 11 * MINUTE;
    expect(await subscribeToTv({ email: "pat@example.com" }, "1.1.1.1", w.deps)).toEqual(TV_SUBSCRIBE_OK);
    expect(w.later).toHaveLength(0);
  });

  it("a failed email keeps the earlier link working and counts against no limit", async () => {
    const w = world();
    await w.subscribe("pat@example.com");
    const first = w.tokenFrom(w.outbox[0]);
    w.mailer.mockImplementationOnce(async () => ({ ok: false, error: "resend_500" }));
    await w.later11("pat@example.com");
    expect(w.db.rows[0].confirm_token_hash).toBe(tvTokenHash(first));
    expect(w.db.confirmSends).toHaveLength(1);
    // The failed try does not start a cooldown either: the person can try again at once.
    await w.subscribe("pat@example.com");
    expect(w.outbox).toHaveLength(2);
    expect(await confirmTvSubscription(w.tokenFrom(w.outbox[1]), { store: w.db.store })).toBe("confirmed");
  });

  it("a failed email to an unsubscribed address leaves it unsubscribed", async () => {
    const w = world();
    await w.subscribe("pat@example.com");
    await unsubscribeFromTv(w.unsubTokenFrom(w.outbox[0]), { store: w.db.store });
    w.mailer.mockImplementationOnce(async () => ({ ok: false, error: "resend_500" }));
    await w.later11("pat@example.com");
    expect(w.db.rows[0]).toMatchObject({ status: "unsubscribed", confirm_token_hash: null });
  });
});

describe("tokens", () => {
  it("stores only the sha256 of the confirm token, never the token", async () => {
    const w = world();
    await w.subscribe("pat@example.com");
    const token = w.tokenFrom(w.outbox[0]);
    expect(validTvToken(token)).toBe(true);
    expect(w.db.rows[0].confirm_token_hash).toBe(tvTokenHash(token));
    expect(w.db.rows[0].confirm_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(w.db.rows)).not.toContain(token);
    expect(newTvConfirmToken()).not.toBe(newTvConfirmToken());
  });

  it("makes the unsubscribe token from the row id with the secret; stores only its hash", async () => {
    const w = world();
    await w.subscribe("pat@example.com");
    const row = w.db.rows[0];
    const token = tvUnsubscribeToken(row.id, SECRET);
    expect(token && validTvToken(token)).toBe(true);
    expect(w.unsubTokenFrom(w.outbox[0])).toBe(token);
    expect(row.unsubscribe_token_hash).toBe(tvTokenHash(token ?? ""));
    expect(tvUnsubscribeToken(row.id, "other-secret")).not.toBe(token);
    expect(tvUnsubscribeToken(row.id, "")).toBeNull();
  });

  it("uses TV_UNSUBSCRIBE_SECRET when it is set, else the service role key", () => {
    expect(tvUnsubscribeSecret({ SUPABASE_SERVICE_ROLE_KEY: "service" })).toBe("service");
    expect(tvUnsubscribeSecret({ SUPABASE_SERVICE_ROLE_KEY: "service", TV_UNSUBSCRIBE_SECRET: " own " })).toBe("own");
    expect(tvUnsubscribeSecret({ SUPABASE_SERVICE_ROLE_KEY: "service", TV_UNSUBSCRIBE_SECRET: " " })).toBe("service");
    expect(tvUnsubscribeSecret({})).toBeUndefined();
    const id = "00000000-0000-4000-8000-000000000001";
    expect(tvUnsubscribeToken(id)).toBe(tvUnsubscribeToken(id, SECRET));
    process.env.TV_UNSUBSCRIBE_SECRET = "tv-own-secret";
    expect(tvUnsubscribeToken(id)).toBe(tvUnsubscribeToken(id, "tv-own-secret"));
    expect(tvUnsubscribeToken(id)).not.toBe(tvUnsubscribeToken(id, SECRET));
  });

  it("re-stores the unsubscribe hash when the secret has changed, so the new link works", async () => {
    const w = world();
    await w.subscribe("pat@example.com");
    const v = { ...w.deps, secret: "rotated-secret" };
    w.db.clock.now += 11 * MINUTE;
    await subscribeToTv({ email: "pat@example.com" }, "1.1.1.1", v);
    await w.flush();
    const latest = w.outbox[w.outbox.length - 1];
    expect(w.unsubTokenFrom(latest)).toBe(tvUnsubscribeToken(w.db.rows[0].id, "rotated-secret"));
    expect(await unsubscribeFromTv(w.unsubTokenFrom(latest), { store: w.db.store })).toEqual({ status: 200, body: { ok: true } });
  });

  it("confirm links work for 7 days", async () => {
    const w = world();
    await w.subscribe("pat@example.com");
    const token = w.tokenFrom(w.outbox[0]);
    w.db.clock.now += TV_CONFIRM_TTL_MS + 1;
    expect(await confirmTvSubscription(token, { store: w.db.store })).toBe("expired");
    expect(w.db.rows[0].status).toBe("pending");

    const v = world();
    await v.subscribe("sam@example.com");
    v.db.clock.now += TV_CONFIRM_TTL_MS - MINUTE;
    expect(await confirmTvSubscription(v.tokenFrom(v.outbox[0]), { store: v.db.store })).toBe("confirmed");
  });

  it("refuses malformed tokens without a lookup", async () => {
    const w = world();
    const spy = vi.spyOn(w.db.store, "confirm");
    for (const token of [null, "", "short", "x".repeat(44), "a".repeat(42) + "!"]) expect(await confirmTvSubscription(token, { store: w.db.store })).toBe("invalid");
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("confirm and unsubscribe", () => {
  it("confirms once and stays confirmed on a second click; unsubscribe stops it and a later sign-up starts over", async () => {
    const w = world();
    await w.subscribe("pat@example.com");
    const token = w.tokenFrom(w.outbox[0]);
    expect(await confirmTvSubscription(token, { store: w.db.store })).toBe("confirmed");
    expect(await confirmTvSubscription(token, { store: w.db.store })).toBe("confirmed");
    expect(w.db.rows[0]).toMatchObject({ status: "confirmed" });
    const unsub = w.unsubTokenFrom(w.outbox[0]);
    expect(await unsubscribeFromTv(unsub, { store: w.db.store })).toEqual({ status: 200, body: { ok: true } });
    expect(await unsubscribeFromTv(unsub, { store: w.db.store })).toEqual({ status: 200, body: { ok: true } });
    expect(w.db.rows[0]).toMatchObject({ status: "unsubscribed", confirm_token_hash: null });
    expect(await confirmTvSubscription(token, { store: w.db.store })).toBe("invalid");
    expect(await unsubscribeFromTv("z".repeat(43), { store: w.db.store })).toEqual({ status: 400, body: { ok: false, error: "invalid_link" } });
    expect(await unsubscribeFromTv("bad", { store: w.db.store })).toEqual({ status: 400, body: { ok: false, error: "invalid_link" } });
    expect(await unsubscribeFromTv(unsub, { store: null })).toEqual({ status: 503, body: { ok: false, error: "unavailable" } });
  });
});

describe("the emails", () => {
  const noDashes = (text: string) => expect(text).not.toMatch(/[–—]/);

  it("confirm email: from Rob Booker, a button to the confirm page, unsubscribe link and List-Unsubscribe headers", () => {
    const confirm = "c".repeat(43);
    const unsub = "u".repeat(43);
    const mail = buildTvConfirmEmail(TV_SITE, confirm, unsub);
    expect(mail.fromName).toBe("Rob Booker");
    expect(senderWithName("Booker Stock Club <noreply@send.robbooker.com>", mail.fromName)).toBe("Rob Booker <noreply@send.robbooker.com>");
    expect(DEFAULT_REPLY_TO).toBe("support@robbooker.com");
    expect(mail.subject).toBe("Confirm your Rob Booker TV emails");
    expect(mail.html).toContain(`href="https://tv.robbooker.com/confirm?t=${confirm}"`);
    expect(mail.html).toContain("Confirm my email");
    expect(mail.html).toContain(`href="https://tv.robbooker.com/unsubscribe?t=${unsub}"`);
    expect(mail.text).toContain(`https://tv.robbooker.com/confirm?t=${confirm}`);
    expect(mail.text).toContain("The link works for 7 days.");
    expect(mail.headers).toEqual({
      "List-Unsubscribe": `<https://tv.robbooker.com/api/tv/subscribe/unsubscribe?t=${unsub}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    expect(mail.html).toContain("Rob Booker TV is for education only, not investment advice.");
    expect(mail.html).not.toContain("Limited-Time Briefing");
    noDashes(mail.html);
    noDashes(mail.text);
  });

  it("links use the TV's domain when public, the chat's /tv when members only, and TV_SITE_URL when set", () => {
    expect(tvMailSite({})).toEqual({ origin: "https://tv.robbooker.com", onTvHost: true });
    expect(tvMailSite({ TV_AUDIENCE: "members" })).toEqual({ origin: "https://chat.robbooker.com", onTvHost: false });
    expect(tvMailSite({ TV_SITE_URL: "https://longboard-git-x.vercel.app/" })).toEqual({ origin: "https://longboard-git-x.vercel.app", onTvHost: false });
    expect(tvMailSite({ TV_SITE_URL: "javascript:alert(1)" })).toEqual({ origin: "https://tv.robbooker.com", onTvHost: true });
    const members = buildTvConfirmEmail({ origin: "https://chat.robbooker.com", onTvHost: false }, "c".repeat(43), "u".repeat(43));
    expect(members.html).toContain(`https://chat.robbooker.com/tv/confirm?t=${"c".repeat(43)}`);
    expect(members.html).toContain(`https://chat.robbooker.com/tv/unsubscribe?t=${"u".repeat(43)}`);
  });

  it("new-episode email: title, short description, still, Watch button to the episode page, unsubscribe", () => {
    const episode = TV_EPISODES[TV_EPISODES.length - 1];
    const unsub = "u".repeat(43);
    const mail = buildTvNewEpisodeEmail(episode, TV_SITE, unsub);
    expect(mail.subject).toBe(tvNewEpisodeSubject(episode));
    expect(mail.subject).toBe(`New on Rob Booker TV: ${episode.title}`);
    expect(mail.fromName).toBe("Rob Booker");
    expect(mail.tag).toBe("tv_new_episode");
    expect(mail.html).toContain(`href="https://tv.robbooker.com/e/${episode.slug}"`);
    expect(mail.html).toContain("Watch now");
    expect(mail.html).toContain(`https://customer-sviw2kuatq9gzfo3.cloudflarestream.com/${episode.streamUid}/thumbnails/thumbnail.jpg`);
    expect(mail.text).toContain(episode.shortDescription.slice(0, 40));
    expect(mail.html).toContain(`https://tv.robbooker.com/unsubscribe?t=${unsub}`);
    expect(mail.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    noDashes(mail.subject);
    noDashes(mail.text.replace(episode.shortDescription, "").replace(episode.title, ""));
  });

  it("the Resend mailer passes an Idempotency-Key only when one is given", async () => {
    process.env.RESEND_API_KEY = "re_test_not_real";
    process.env.MEMBERS_FROM_EMAIL = "Booker Stock Club <noreply@send.robbooker.com>";
    const calls: Array<Record<string, string>> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      calls.push(init.headers as Record<string, string>);
      return new Response("{}", { status: 200 });
    }));
    const { resendMailer } = await vi.importActual<typeof import("@/lib/members/welcome")>("@/lib/members/welcome");
    const mail = { to: "a@example.com", subject: "s", text: "t", html: "<p>t</p>", tag: "x" };
    expect(await resendMailer(mail)).toEqual({ ok: true });
    expect(await resendMailer({ ...mail, idempotencyKey: "tv-abc-jacob-little" })).toEqual({ ok: true });
    expect(calls[0]).not.toHaveProperty("Idempotency-Key");
    expect(calls[1]["Idempotency-Key"]).toBe("tv-abc-jacob-little");
  });
});

describe("sending a new episode", () => {
  async function confirmedWorld(emails: string[]) {
    const w = world();
    for (const email of emails) await w.subscribe(email);
    for (const mail of w.outbox.slice()) await confirmTvSubscription(w.tokenFrom(mail), { store: w.db.store });
    return w;
  }

  it("emails each confirmed subscriber once; a second run sends nothing; failures are retried", async () => {
    const w = await confirmedWorld(["a@example.com", "b@example.com", "c@example.com"]);
    await w.subscribe("pending@example.com");
    const episode = tvEpisodeBySlug("jesse-livermore") ?? TV_EPISODES[0];
    const sent: Mail[] = [];
    let failB = true;
    const mailer = vi.fn(async (mail: Mail) => {
      if (mail.to === "b@example.com" && failB) return { ok: false, error: "resend_500" };
      sent.push(mail);
      return { ok: true };
    });
    const deps = { store: w.db.sendStore, mailer, site: TV_SITE, secret: SECRET };
    expect(await sendTvNewEpisode(episode, deps)).toEqual({ recipients: 3, sent: 2, failed: 1, skipped: 0 });
    expect(sent.map((m) => m.to).sort()).toEqual(["a@example.com", "c@example.com"]);
    const a = w.db.rows.find((r) => r.email === "a@example.com");
    const toA = sent.find((m) => m.to === "a@example.com");
    expect(toA?.html).toContain(`unsubscribe?t=${tvUnsubscribeToken(a?.id ?? "", SECRET)}`);
    // Each email carries its own Resend Idempotency-Key.
    expect(toA?.idempotencyKey).toBe(tvEpisodeIdempotencyKey(a?.id ?? "", episode.slug));
    expect(toA?.idempotencyKey).toBe(`tv-${a?.id}-${episode.slug}`);
    failB = false;
    expect(await sendTvNewEpisode(episode, deps)).toEqual({ recipients: 1, sent: 1, failed: 0, skipped: 0 });
    expect(await sendTvNewEpisode(episode, deps)).toEqual({ recipients: 0, sent: 0, failed: 0, skipped: 0 });
    expect(sent.filter((m) => m.to === "a@example.com")).toHaveLength(1);
    const other = TV_EPISODES.find((e) => e.slug !== episode.slug) ?? episode;
    expect((await sendTvNewEpisode(other, deps)).sent).toBe(3);
  });

  it("skips anyone another run already claimed, and nobody who unsubscribed; reports stuck sends", async () => {
    const w = await confirmedWorld(["a@example.com", "b@example.com"]);
    await unsubscribeFromTv(w.unsubTokenFrom(w.outbox[1]), { store: w.db.store });
    const episode = TV_EPISODES[0];
    const recipients = await w.db.sendStore.recipients(episode.slug);
    expect(recipients.map((r) => r.email)).toEqual(["a@example.com"]);
    await w.db.sendStore.claim(recipients[0].id, episode.slug);
    const mailer = vi.fn(async () => ({ ok: true }));
    const store = { ...w.db.sendStore, recipients: async () => recipients };
    expect(await sendTvNewEpisode(episode, { store, mailer, site: TV_SITE, secret: SECRET })).toEqual({ recipients: 1, sent: 0, failed: 0, skipped: 1 });
    expect(mailer).not.toHaveBeenCalled();
    expect(await w.db.sendStore.stuckSends(episode.slug, 0)).toBe(1);
  });

  it("gives a one-line SQL to mark stuck sends failed, for a real episode slug only", () => {
    expect(tvStuckSendsResetSql("jacob-little")).toBe(
      "update public.tv_subscriber_sends set status = 'failed', error = 'reset_by_hand' where episode_slug = 'jacob-little' and status = 'sending' and created_at < now() - interval '15 minutes';",
    );
    expect(() => tvStuckSendsResetSql("x'; drop table y; --")).toThrow();
  });
});

// ---- The routes ----

const req = (url: string, init: { method?: string; body?: string; type?: string; origin?: string; host?: string; ip?: string } = {}) => {
  const u = new URL(url);
  const headers: Record<string, string> = { host: init.host ?? u.host, "x-forwarded-for": init.ip ?? "203.0.113.50" };
  if (init.type) headers["content-type"] = init.type;
  if (init.origin) headers.origin = init.origin;
  return new NextRequest(url, { method: init.method ?? (init.body !== undefined ? "POST" : "GET"), headers, body: init.body });
};
const json = (value: unknown) => ({ body: JSON.stringify(value), type: "application/json" });
const form = (value: Record<string, string>) => ({ body: new URLSearchParams(value).toString(), type: "application/x-www-form-urlencoded" });

describe("POST /api/tv/subscribe", () => {
  it("answers first, then sends one confirm email through after(); a repeat sends nothing", async () => {
    const res = await postSubscribe(req("https://tv.robbooker.com/api/tv/subscribe", { ...json({ email: "Pat@Example.com", source: "series", tv_hp: "" }), origin: "https://tv.robbooker.com" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(fakeResend).not.toHaveBeenCalled();
    expect(deferred).toHaveLength(1);
    await flushDeferred();
    expect(fakeResend).toHaveBeenCalledTimes(1);
    const mail = fakeResend.mock.calls[0][0] as Mail;
    expect(mail).toMatchObject({ to: "pat@example.com", fromName: "Rob Booker", tag: "tv_confirm" });
    expect(mail.text).toContain("https://tv.robbooker.com/confirm?t=");
    const again = await postSubscribe(req("https://tv.robbooker.com/api/tv/subscribe", json({ email: "pat@example.com" })));
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ok: true });
    expect(deferred).toHaveLength(0);
    expect(fakeResend).toHaveBeenCalledTimes(1);
  });

  it("works on the chat's domain too, and refuses another site's form, bad JSON and bad addresses", async () => {
    expect((await postSubscribe(req("https://chat.robbooker.com/api/tv/subscribe", json({ email: "a@example.com" })))).status).toBe(200);
    expect((await postSubscribe(req("https://tv.robbooker.com/api/tv/subscribe", { ...json({ email: "b@example.com" }), origin: "https://evil.example" }))).status).toBe(403);
    expect((await postSubscribe(req("https://tv.robbooker.com/api/tv/subscribe", { body: "{nope", type: "application/json" }))).status).toBe(400);
    const bad = await postSubscribe(req("https://tv.robbooker.com/api/tv/subscribe", json({ email: "nope" })));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ message: "Please enter a valid email address." });
  });

  it("limits sign-ups per address (429 on the sixth in 10 minutes)", async () => {
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await postSubscribe(req("https://tv.robbooker.com/api/tv/subscribe", { ...json({ email: `p${i}@example.com` }), ip: "198.51.100.7" }))).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it("answers 503 when the database is not configured", async () => {
    admin.mockReturnValue(null);
    expect((await postSubscribe(req("https://tv.robbooker.com/api/tv/subscribe", json({ email: "a@example.com" })))).status).toBe(503);
    await flushDeferred();
    expect(fakeResend).not.toHaveBeenCalled();
  });
});

describe("/api/tv/subscribe/confirm", () => {
  async function signedUpToken() {
    await postSubscribe(req("https://tv.robbooker.com/api/tv/subscribe", json({ email: "pat@example.com" })));
    await flushDeferred();
    return /confirm\?t=([A-Za-z0-9_-]{43})/.exec((fakeResend.mock.calls[0][0] as Mail).text)?.[1] ?? "";
  }

  it("GET only goes to the confirm page (a mail scanner confirms nobody)", async () => {
    const token = await signedUpToken();
    const tv = await getConfirm(req(`https://tv.robbooker.com/api/tv/subscribe/confirm?t=${token}`));
    expect(tv.status).toBe(303);
    expect(tv.headers.get("location")).toBe(`https://tv.robbooker.com/confirm?t=${token}`);
    expect(tv.headers.get("referrer-policy")).toBe("no-referrer");
    const chat = await getConfirm(req(`https://chat.robbooker.com/api/tv/subscribe/confirm?t=${token}`));
    expect(chat.headers.get("location")).toBe(`https://chat.robbooker.com/tv/confirm?t=${token}`);
    expect(memory.current?.rows[0].status).toBe("pending");
  });

  it("the page's POST confirms and goes to the TV home's note, with no token in the address", async () => {
    const token = await signedUpToken();
    const res = await postConfirm(req("https://tv.robbooker.com/api/tv/subscribe/confirm", { ...form({ t: token }), origin: "https://tv.robbooker.com" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://tv.robbooker.com/?subscribe=confirmed");
    expect(res.headers.get("location")).not.toContain(token);
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(memory.current?.rows[0].status).toBe("confirmed");
    const viaJson = await postConfirm(req("https://chat.robbooker.com/api/tv/subscribe/confirm", json({ t: token })));
    expect(viaJson.headers.get("location")).toBe("https://chat.robbooker.com/tv?subscribe=confirmed");
  });

  // Regression (12-18): Chrome posts a form from a no-referrer page with "Origin: null"; the
  // origin check turned that into ?subscribe=error and nobody could confirm.
  it("confirms a form post that arrives with Origin: null (a no-referrer page's form)", async () => {
    const token = await signedUpToken();
    const res = await postConfirm(req("https://tv.robbooker.com/api/tv/subscribe/confirm", { ...form({ t: token }), origin: "null" }));
    expect(res.headers.get("location")).toBe("https://tv.robbooker.com/?subscribe=confirmed");
    expect(memory.current?.rows[0].status).toBe("confirmed");
  });

  it("the confirm page's referrer policy lets the browser send its real Origin and never the token", async () => {
    const { metadata } = await import("@/app/tv/confirm/page");
    expect(["strict-origin", "origin", "same-origin", "strict-origin-when-cross-origin"]).toContain(metadata.referrer);
  });

  it("says when a link is bad or expired, or the database is down; refuses another site's form", async () => {
    const token = await signedUpToken();
    const bad = await postConfirm(req("https://chat.robbooker.com/api/tv/subscribe/confirm", form({ t: "nope" })));
    expect(bad.headers.get("location")).toBe("https://chat.robbooker.com/tv?subscribe=invalid");
    const evil = await postConfirm(req("https://tv.robbooker.com/api/tv/subscribe/confirm", { ...form({ t: token }), origin: "https://evil.example" }));
    expect(evil.headers.get("location")).toBe("https://tv.robbooker.com/?subscribe=error");
    expect(memory.current?.rows[0].status).toBe("pending");
    if (memory.current) memory.current.clock.now += TV_CONFIRM_TTL_MS + 1;
    const late = await postConfirm(req("https://chat.robbooker.com/api/tv/subscribe/confirm", form({ t: token })));
    expect(late.headers.get("location")).toBe("https://chat.robbooker.com/tv?subscribe=expired");
    admin.mockReturnValue(null);
    const down = await postConfirm(req("https://chat.robbooker.com/api/tv/subscribe/confirm", form({ t: token })));
    expect(down.headers.get("location")).toBe("https://chat.robbooker.com/tv?subscribe=error");
  });
});

describe("/api/tv/subscribe/unsubscribe", () => {
  async function confirmedUnsubToken() {
    await postSubscribe(req("https://tv.robbooker.com/api/tv/subscribe", json({ email: "pat@example.com" })));
    await flushDeferred();
    const text = (fakeResend.mock.calls[0][0] as Mail).text;
    const confirm = /confirm\?t=([A-Za-z0-9_-]{43})/.exec(text)?.[1] ?? "";
    await postConfirm(req("https://tv.robbooker.com/api/tv/subscribe/confirm", form({ t: confirm })));
    expect(memory.current?.rows[0].status).toBe("confirmed");
    return /unsubscribe\?t=([A-Za-z0-9_-]{43})/.exec(text)?.[1] ?? "";
  }

  it("GET only goes to the page (a link checker unsubscribes nobody)", async () => {
    const token = await confirmedUnsubToken();
    const tv = await getUnsubscribe(req(`https://tv.robbooker.com/api/tv/subscribe/unsubscribe?t=${token}`));
    expect(tv.status).toBe(303);
    expect(tv.headers.get("location")).toBe(`https://tv.robbooker.com/unsubscribe?t=${token}`);
    const chat = await getUnsubscribe(req(`https://chat.robbooker.com/api/tv/subscribe/unsubscribe?t=${token}`));
    expect(chat.headers.get("location")).toBe(`https://chat.robbooker.com/tv/unsubscribe?t=${token}`);
    expect(memory.current?.rows[0].status).toBe("confirmed");
  });

  it("mail apps' one-click POST unsubscribes", async () => {
    const token = await confirmedUnsubToken();
    const res = await postUnsubscribe(req(`https://tv.robbooker.com/api/tv/subscribe/unsubscribe?t=${token}`, { body: "List-Unsubscribe=One-Click", type: "application/x-www-form-urlencoded" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(memory.current?.rows[0].status).toBe("unsubscribed");
  });

  it("the page's button posts and comes back to the page, done or failed", async () => {
    const token = await confirmedUnsubToken();
    const done = await postUnsubscribe(req("https://tv.robbooker.com/api/tv/subscribe/unsubscribe", form({ t: token, from: "page" })));
    expect(done.status).toBe(303);
    expect(done.headers.get("location")).toBe("https://tv.robbooker.com/unsubscribe?done=1");
    const bad = await postUnsubscribe(req("https://chat.robbooker.com/api/tv/subscribe/unsubscribe", form({ t: "q".repeat(43), from: "page" })));
    expect(bad.headers.get("location")).toBe(`https://chat.robbooker.com/tv/unsubscribe?t=${"q".repeat(43)}&failed=invalid_link`);
    const viaJson = await postUnsubscribe(req("https://tv.robbooker.com/api/tv/subscribe/unsubscribe", json({ t: token })));
    expect(viaJson.status).toBe(200);
  });
});
