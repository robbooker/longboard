import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthResult } from "@/lib/auth";
import { WEBINAR_EMAIL_RISK_LINE, buildWebinarConfirmationEmail, buildWebinarTokenUrl } from "@/lib/webinar/register";
import {
  WEBINAR_REMINDER_KEYS,
  WEBINAR_REMINDER_MAIL_TAG,
  buildWebinarReminderEmail,
  getActiveWebinarReminders,
  getWebinarReminderWindows,
  isWebinarRemindersEnabled,
  runWebinarReminders,
  supabaseWebinarReminderStore,
  type WebinarReminderKey,
} from "@/lib/webinar/reminders";
import { SECOND_PAYCHECK_WEBINAR, type WebinarConfig } from "@/lib/webinar/secondPaycheck";

type RegistrationRow = {
  id: string;
  webinar_slug: string;
  first_name: string;
  email: string;
  flagged: boolean;
  watch_token: string | null;
  created_at: string;
};

type ReminderSendRow = {
  registration_id: string;
  reminder: WebinarReminderKey;
  sent_at: string;
  status: "sent" | "failed";
  error: string | null;
};

type AnyRow = Record<string, unknown>;

type QueryFilter =
  | { kind: "eq"; col: string; val: unknown }
  | { kind: "lte"; col: string; val: string }
  | { kind: "in"; col: string; vals: unknown[] }
  | { kind: "not_is_null"; col: string };

function fakeToken(seed: string): string {
  return createHash("sha256").update(`reminder-token:${seed}`).digest("hex");
}

function createFakeReminderSupabase() {
  const registrations: RegistrationRow[] = [];
  const sends: ReminderSendRow[] = [];

  const tableRows = (table: string): AnyRow[] => {
    if (table === "webinar_registrations") return registrations as unknown as AnyRow[];
    if (table === "webinar_reminder_sends") return sends as unknown as AnyRow[];
    throw new Error(`Unexpected table: ${table}`);
  };

  const matches = (row: AnyRow, filters: QueryFilter[]) =>
    filters.every((filter) => {
      const value = row[filter.col];
      if (filter.kind === "eq") return value === filter.val;
      if (filter.kind === "not_is_null") return value !== null && value !== undefined;
      if (filter.kind === "in") return filter.vals.includes(value);
      return typeof value === "string" && value <= filter.val;
    });

  const pick = (row: AnyRow, columns: string) => {
    if (columns === "*") return { ...row };
    const out: AnyRow = {};
    for (const col of columns.split(",").map((c) => c.trim())) {
      out[col] = row[col];
    }
    return out;
  };

  const client = {
    from(table: string) {
      const makeBuilder = (
        op: "select" | "upsert" | "update",
        payload?: AnyRow,
        selectCols = "*",
        upsertOpts?: { onConflict?: string; ignoreDuplicates?: boolean },
      ) => {
        const filters: QueryFilter[] = [];
        const orders: { col: string; ascending: boolean }[] = [];
        let rangeBounds: { from: number; to: number } | null = null;
        let returningCols: string | null = op === "select" ? selectCols : null;

        const execute = (): { data: unknown; error: { code?: string; message: string } | null } => {
          const rows = tableRows(table);

          if (op === "select") {
            let found = rows.filter((row) => matches(row, filters));
            if (orders.length > 0) {
              found = [...found].sort((a, b) => {
                for (const ord of orders) {
                  const av = String(a[ord.col] ?? "");
                  const bv = String(b[ord.col] ?? "");
                  if (av !== bv) return ord.ascending ? av.localeCompare(bv) : bv.localeCompare(av);
                }
                return 0;
              });
            }
            if (rangeBounds) {
              found = found.slice(rangeBounds.from, rangeBounds.to + 1);
            }
            return { data: found.map((row) => pick(row, selectCols)), error: null };
          }

          if (op === "upsert") {
            if (table !== "webinar_reminder_sends") {
              throw new Error(`Unexpected upsert on ${table}`);
            }
            const p = payload!;
            const exists = sends.some(
              (s) => s.registration_id === p.registration_id && s.reminder === p.reminder,
            );
            if (exists) {
              if (upsertOpts?.ignoreDuplicates) {
                return { data: returningCols ? [] : null, error: null };
              }
              return { data: null, error: { code: "23505", message: "duplicate key" } };
            }
            const created: ReminderSendRow = {
              registration_id: String(p.registration_id),
              reminder: p.reminder as WebinarReminderKey,
              sent_at: String(p.sent_at),
              status: (p.status as "sent" | "failed") ?? "sent",
              error: (p.error as string | null) ?? null,
            };
            sends.push(created);
            return {
              data: returningCols ? [pick(created as unknown as AnyRow, returningCols)] : null,
              error: null,
            };
          }

          const p = payload!;
          const updated: AnyRow[] = [];
          for (const row of rows) {
            if (!matches(row, filters)) continue;
            Object.assign(row, p);
            updated.push(row);
          }
          return {
            data: returningCols ? updated.map((row) => pick(row, returningCols!)) : null,
            error: null,
          };
        };

        const builder = {
          eq(col: string, val: unknown) {
            filters.push({ kind: "eq", col, val });
            return builder;
          },
          lte(col: string, val: string) {
            filters.push({ kind: "lte", col, val });
            return builder;
          },
          in(col: string, vals: unknown[]) {
            filters.push({ kind: "in", col, vals });
            return builder;
          },
          not(col: string, operator: string, val: unknown) {
            if (operator === "is" && val === null) {
              filters.push({ kind: "not_is_null", col });
              return builder;
            }
            throw new Error(`Unsupported not filter: ${operator}`);
          },
          order(col: string, opts?: { ascending?: boolean }) {
            orders.push({ col, ascending: opts?.ascending !== false });
            return builder;
          },
          range(from: number, to: number) {
            rangeBounds = { from, to };
            return builder;
          },
          select(cols: string) {
            returningCols = cols;
            return builder;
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
        select(cols: string) {
          return makeBuilder("select", undefined, cols);
        },
        upsert(row: AnyRow, opts?: { onConflict?: string; ignoreDuplicates?: boolean }) {
          return makeBuilder("upsert", row, "*", opts);
        },
        update(patch: AnyRow) {
          return makeBuilder("update", patch);
        },
      };
    },
  };

  return {
    db: client as unknown as SupabaseClient,
    registrations,
    sends,
    seedRegistration(partial: Partial<RegistrationRow> & { id: string; email: string; created_at: string }) {
      const row: RegistrationRow = {
        webinar_slug: SECOND_PAYCHECK_WEBINAR.slug,
        first_name: "Alex",
        flagged: false,
        watch_token: fakeToken(partial.id),
        ...partial,
      };
      registrations.push(row);
      return row;
    },
  };
}

const hoisted = vi.hoisted(() => ({
  adminClient: null as SupabaseClient | null,
  authResult: { ok: false, status: 401, error: "unauthenticated" } as AuthResult,
}));

vi.mock("@/lib/chatAdmin", () => ({
  createChatAdminClient: () => hoisted.adminClient,
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: async () => hoisted.authResult,
}));

import { GET as GET_CRON } from "@/app/api/cron/webinar-reminders/route";
import { GET as GET_PREVIEW } from "@/app/api/admin/webinar/reminders/preview/route";

type ResendPayload = {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
  tags: { name: string; value: string }[];
};

let fake: ReturnType<typeof createFakeReminderSupabase>;
let outbox: ResendPayload[];
let resendStatus = 200;

function cronRequest(query = "", authHeader?: string) {
  const headers: Record<string, string> = {};
  if (authHeader !== undefined) headers.authorization = authHeader;
  return GET_CRON(
    new NextRequest(`https://chat.robbooker.com/api/cron/webinar-reminders${query}`, {
      method: "GET",
      headers,
    }),
  );
}

function previewRequest(query = "") {
  return GET_PREVIEW(
    new NextRequest(`https://chat.robbooker.com/api/admin/webinar/reminders/preview${query}`, {
      method: "GET",
    }),
  );
}

beforeEach(() => {
  fake = createFakeReminderSupabase();
  hoisted.adminClient = fake.db;
  hoisted.authResult = {
    ok: true,
    user: { id: "admin-1", email: "admin@example.test", role: "admin" },
  };
  outbox = [];
  resendStatus = 200;

  vi.stubEnv("CRON_SECRET", "synthetic-reminder-cron-secret");
  vi.stubEnv("WEBINAR_REMINDERS", "off");
  vi.stubEnv("RESEND_API_KEY", "re_synthetic_reminder_key");
  vi.stubEnv("MEMBERS_FROM_EMAIL", "Rob Booker <webinar@example.test>");
  vi.stubEnv("MEMBERS_CHAT_URL", "https://chat.robbooker.com");

  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).startsWith("https://api.resend.com/")) {
      if (resendStatus !== 200) return new Response("{}", { status: resendStatus });
      outbox.push(JSON.parse(String(init?.body)) as ResendPayload);
      return new Response(JSON.stringify({ id: "email_reminder_test" }), { status: 200 });
    }
    throw new Error(`Unexpected network fetch in test: ${String(url)}`);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("webinar reminder due-window maths", () => {
  // SECOND_PAYCHECK_WEBINAR.startsAtIso = "2026-12-18T17:00:00Z"
  // day_before:  2026-12-17T17:00:00Z .. 2026-12-18T13:00:00Z
  // morning_of:  2026-12-18T13:00:00Z .. 2026-12-18T16:00:00Z
  // hour_before: 2026-12-18T16:00:00Z .. 2026-12-18T17:00:00Z
  it("computes non-overlapping windows relative to startsAtIso", () => {
    const windows = getWebinarReminderWindows(SECOND_PAYCHECK_WEBINAR);
    expect(windows.map((w) => w.key)).toEqual(["day_before", "morning_of", "hour_before"]);
    expect(windows[0].dueAtIso).toBe("2026-12-17T17:00:00.000Z");
    expect(windows[0].closesAtIso).toBe("2026-12-18T13:00:00.000Z");
    expect(windows[1].dueAtIso).toBe("2026-12-18T13:00:00.000Z");
    expect(windows[1].closesAtIso).toBe("2026-12-18T16:00:00.000Z");
    expect(windows[2].dueAtIso).toBe("2026-12-18T16:00:00.000Z");
    expect(windows[2].closesAtIso).toBe("2026-12-18T17:00:00.000Z");
  });

  it("activates the right reminder before due, inside window, at next reminder due, and never at or after start", () => {
    const activeKeys = (iso: string) =>
      getActiveWebinarReminders(SECOND_PAYCHECK_WEBINAR, new Date(iso)).map((w) => w.key);

    // Before day_before due
    expect(activeKeys("2026-12-17T16:59:59Z")).toEqual([]);
    // Exactly at day_before due and inside window
    expect(activeKeys("2026-12-17T17:00:00Z")).toEqual(["day_before"]);
    expect(activeKeys("2026-12-18T12:59:59Z")).toEqual(["day_before"]);
    // Once morning_of is due, day_before is closed
    expect(activeKeys("2026-12-18T13:00:00Z")).toEqual(["morning_of"]);
    expect(activeKeys("2026-12-18T15:59:59Z")).toEqual(["morning_of"]);
    // Once hour_before is due, morning_of is closed
    expect(activeKeys("2026-12-18T16:00:00Z")).toEqual(["hour_before"]);
    expect(activeKeys("2026-12-18T16:59:59Z")).toEqual(["hour_before"]);
    // At start and after start: never active
    expect(activeKeys("2026-12-18T17:00:00Z")).toEqual([]);
    expect(activeKeys("2026-12-18T17:30:00Z")).toEqual([]);
  });

  it("returns no windows when startsAtIso is null or invalid", () => {
    expect(getWebinarReminderWindows({ startsAtIso: null })).toEqual([]);
    expect(getWebinarReminderWindows({ startsAtIso: "not-a-date" })).toEqual([]);
  });

  it("parses the WEBINAR_REMINDERS owner switch strictly (trim + lower-case === 'on')", () => {
    expect(isWebinarRemindersEnabled("on")).toBe(true);
    expect(isWebinarRemindersEnabled(" ON ")).toBe(true);
    expect(isWebinarRemindersEnabled("On\n")).toBe(true);
    expect(isWebinarRemindersEnabled(undefined)).toBe(false);
    expect(isWebinarRemindersEnabled("")).toBe(false);
    expect(isWebinarRemindersEnabled("off")).toBe(false);
    expect(isWebinarRemindersEnabled("true")).toBe(false);
    expect(isWebinarRemindersEnabled("1")).toBe(false);
  });
});

describe("webinar reminder email builders", () => {
  const sampleToken = fakeToken("builder-sample");
  const siteUrl = () => "https://chat.robbooker.com";
  const expectedLink = buildWebinarTokenUrl(sampleToken, siteUrl);

  it("renders exact subjects, bodies, personal link, risk line, tag, and never uses 'live' or em dashes", () => {
    const dayBefore = buildWebinarReminderEmail(
      "day_before",
      "Alex",
      SECOND_PAYCHECK_WEBINAR,
      sampleToken,
      siteUrl,
    );
    expect(dayBefore.subject).toBe('Tomorrow at noon Eastern: The "Second Paycheck" Protocol');
    expect(dayBefore.text).toContain(
      "Your briefing opens tomorrow, Friday, December 18 at 12:00 PM Eastern. It runs about 90 minutes.",
    );
    expect(dayBefore.text).toContain(
      "Your personal link is below. Keep this email handy, or add it to your calendar now.",
    );
    expect(dayBefore.text).toContain("/api/webinar/calendar");
    expect(dayBefore.html).toContain("Add it to your calendar:");

    const morningOf = buildWebinarReminderEmail(
      "morning_of",
      "Alex",
      SECOND_PAYCHECK_WEBINAR,
      sampleToken,
      siteUrl,
    );
    expect(morningOf.subject).toBe("Today at noon Eastern: your briefing");
    expect(morningOf.text).toContain(
      'The "Second Paycheck" Protocol opens today at 12:00 PM Eastern.',
    );
    expect(morningOf.text).toContain(
      "Set aside about 90 minutes and have something to take notes with. Your link will work right at noon.",
    );
    expect(morningOf.html).not.toContain("Add it to your calendar:");

    const hourBefore = buildWebinarReminderEmail(
      "hour_before",
      "Alex",
      SECOND_PAYCHECK_WEBINAR,
      sampleToken,
      siteUrl,
    );
    expect(hourBefore.subject).toBe("One hour to go");
    expect(hourBefore.text).toContain("Your briefing opens in one hour, at 12:00 PM Eastern.");
    expect(hourBefore.text).toContain(
      "Click the button a minute or two before noon and you are in.",
    );
    expect(hourBefore.html).not.toContain("Add it to your calendar:");

    for (const mail of [dayBefore, morningOf, hourBefore]) {
      expect(mail.tag).toBe(WEBINAR_REMINDER_MAIL_TAG);
      expect(mail.text).toContain("Hi Alex,");
      expect(mail.text).toContain(expectedLink);
      expect(mail.text).toContain(WEBINAR_EMAIL_RISK_LINE);
      expect(mail.html).toContain("Hi Alex,");
      expect(mail.html).toContain(expectedLink);
      expect(mail.html).toContain("Open your briefing page");
      expect(mail.html).toContain(WEBINAR_EMAIL_RISK_LINE);

      // Never the word "live" and never em dashes in user-facing text
      expect(mail.subject).not.toMatch(/\blive\b/i);
      expect(mail.text).not.toMatch(/\blive\b/i);
      const visibleHtmlText = mail.html.replace(/<[^>]+>/g, " ");
      expect(visibleHtmlText).not.toMatch(/\blive\b/i);
      expect(mail.subject).not.toContain("\u2014");
      expect(mail.text).not.toContain("\u2014");
      expect(mail.html).not.toMatch(/\u2014|&mdash;|&#8212;/i);
    }
  });

  it("derives non-noon times and duration from config and HTML-escapes firstName", () => {
    const altConfig: WebinarConfig = {
      ...SECOND_PAYCHECK_WEBINAR,
      dateLabel: "Monday, December 21",
      startsAtIso: "2026-12-21T19:00:00Z",
      timeLabel: "2:00 PM Eastern",
      durationMinutes: 60,
    };

    const dayBefore = buildWebinarReminderEmail(
      "day_before",
      "<Rob & 'Alex'>",
      altConfig,
      sampleToken,
      siteUrl,
    );
    expect(dayBefore.subject).toBe('Tomorrow at 2:00 PM Eastern: The "Second Paycheck" Protocol');
    expect(dayBefore.text).toContain("It runs about 60 minutes.");
    expect(dayBefore.html).toContain("Hi &lt;Rob &amp; &#39;Alex&#39;&gt;,");
    expect(dayBefore.html).not.toContain("<Rob");

    const morningOf = buildWebinarReminderEmail("morning_of", "Rob", altConfig, sampleToken, siteUrl);
    expect(morningOf.subject).toBe("Today at 2:00 PM Eastern: your briefing");
    expect(morningOf.text).toContain("Your link will work right at 2:00 PM.");

    const hourBefore = buildWebinarReminderEmail("hour_before", "Rob", altConfig, sampleToken, siteUrl);
    expect(hourBefore.text).toContain("Click the button a minute or two before 2:00 PM and you are in.");
  });
});

describe("webinar reminder runner & store", () => {
  it("excludes flagged registrants, missing watch tokens, other slugs, and people registered after due time", async () => {
    // day_before due = 2026-12-17T17:00:00Z
    fake.seedRegistration({
      id: "reg-before",
      first_name: "Early",
      email: "early@example.test",
      created_at: "2026-12-16T10:00:00Z",
    });
    fake.seedRegistration({
      id: "reg-exact",
      first_name: "Exact",
      email: "exact@example.test",
      created_at: "2026-12-17T17:00:00.000Z",
    });
    fake.seedRegistration({
      id: "reg-after",
      first_name: "Late",
      email: "late@example.test",
      created_at: "2026-12-17T17:00:01.000Z",
    });
    fake.seedRegistration({
      id: "reg-flagged",
      first_name: "Bot",
      email: "bot@example.test",
      flagged: true,
      created_at: "2026-12-16T10:00:00Z",
    });
    fake.seedRegistration({
      id: "reg-no-token",
      first_name: "NoToken",
      email: "notoken@example.test",
      watch_token: null,
      created_at: "2026-12-16T10:00:00Z",
    });
    fake.seedRegistration({
      id: "reg-other-slug",
      webinar_slug: "other-webinar",
      first_name: "Other",
      email: "other@example.test",
      created_at: "2026-12-16T10:00:00Z",
    });

    const sentTo: string[] = [];
    const store = supabaseWebinarReminderStore(fake.db);
    const result = await runWebinarReminders({
      config: SECOND_PAYCHECK_WEBINAR,
      store,
      mailer: async (mail) => {
        sentTo.push(mail.to);
        return { ok: true };
      },
      now: () => new Date("2026-12-17T18:00:00Z"),
      sleep: async () => {},
    });

    expect(result).toEqual({
      reminder: "day_before",
      due: 2,
      sent: 2,
      failed: 0,
      remaining: 0,
    });
    expect(sentTo).toEqual(["early@example.test", "exact@example.test"]);

    // When morning_of opens (2026-12-18T13:00:00Z), reg-after IS eligible for morning_of
    const morningTo: string[] = [];
    const morningResult = await runWebinarReminders({
      config: SECOND_PAYCHECK_WEBINAR,
      store,
      mailer: async (mail) => {
        morningTo.push(mail.to);
        return { ok: true };
      },
      now: () => new Date("2026-12-18T13:05:00Z"),
      sleep: async () => {},
    });

    expect(morningResult).toEqual({
      reminder: "morning_of",
      due: 3,
      sent: 3,
      failed: 0,
      remaining: 0,
    });
    expect(morningTo).toEqual(["early@example.test", "exact@example.test", "late@example.test"]);
  });

  it("enforces claim-then-send so a second run or overlapping run never sends twice", async () => {
    fake.seedRegistration({
      id: "reg-1",
      first_name: "Alice",
      email: "alice@example.test",
      created_at: "2026-12-15T12:00:00Z",
    });
    fake.seedRegistration({
      id: "reg-2",
      first_name: "Bob",
      email: "bob@example.test",
      created_at: "2026-12-15T12:05:00Z",
    });

    const store = supabaseWebinarReminderStore(fake.db);
    const mailer = vi.fn(async () => ({ ok: true }));
    const now = () => new Date("2026-12-17T17:10:00Z");

    // Two overlapping runs starting simultaneously
    const [r1, r2] = await Promise.all([
      runWebinarReminders({ config: SECOND_PAYCHECK_WEBINAR, store, mailer, now, sleep: async () => {} }),
      runWebinarReminders({ config: SECOND_PAYCHECK_WEBINAR, store, mailer, now, sleep: async () => {} }),
    ]);

    expect(r1.sent + r2.sent).toBe(2);
    expect(mailer).toHaveBeenCalledTimes(2);
    expect(fake.sends).toHaveLength(2);
    expect(fake.sends.every((s) => s.status === "sent")).toBe(true);

    // A subsequent run sends nothing
    const r3 = await runWebinarReminders({
      config: SECOND_PAYCHECK_WEBINAR,
      store,
      mailer,
      now,
      sleep: async () => {},
    });
    expect(r3).toEqual({
      reminder: "day_before",
      due: 0,
      sent: 0,
      failed: 0,
      remaining: 0,
    });
    expect(mailer).toHaveBeenCalledTimes(2);
  });

  it("marks failed sends with error and does not retry automatically on a subsequent run", async () => {
    fake.seedRegistration({
      id: "reg-ok",
      first_name: "Good",
      email: "good@example.test",
      created_at: "2026-12-15T12:00:00Z",
    });
    fake.seedRegistration({
      id: "reg-fail",
      first_name: "Bad",
      email: "bad@example.test",
      created_at: "2026-12-15T12:01:00Z",
    });

    const store = supabaseWebinarReminderStore(fake.db);
    const mailer = vi.fn(async (mail: { to: string }) => {
      if (mail.to === "bad@example.test") {
        return { ok: false, error: "resend_500 for bad@example.test" };
      }
      return { ok: true };
    });

    const first = await runWebinarReminders({
      config: SECOND_PAYCHECK_WEBINAR,
      store,
      mailer,
      now: () => new Date("2026-12-18T16:05:00Z"),
      sleep: async () => {},
    });
    expect(first).toEqual({
      reminder: "hour_before",
      due: 2,
      sent: 1,
      failed: 1,
      remaining: 0,
    });

    const failedRow = fake.sends.find((s) => s.registration_id === "reg-fail");
    expect(failedRow).toMatchObject({
      registration_id: "reg-fail",
      reminder: "hour_before",
      status: "failed",
    });
    expect(failedRow?.error).toContain("resend_500");
    expect(failedRow?.error).not.toContain("bad@example.test");

    // Next run must NOT retry the failed send
    const second = await runWebinarReminders({
      config: SECOND_PAYCHECK_WEBINAR,
      store,
      mailer,
      now: () => new Date("2026-12-18T16:10:00Z"),
      sleep: async () => {},
    });
    expect(second).toEqual({
      reminder: "hour_before",
      due: 0,
      sent: 0,
      failed: 0,
      remaining: 0,
    });
    expect(mailer).toHaveBeenCalledTimes(2);
  });

  it("caps sends per run, paces between sends, and stops before the runtime budget", async () => {
    for (let i = 1; i <= 5; i++) {
      fake.seedRegistration({
        id: `reg-${i}`,
        first_name: `Person ${i}`,
        email: `person${i}@example.test`,
        created_at: `2026-12-15T12:0${i}:00Z`,
      });
    }

    const store = supabaseWebinarReminderStore(fake.db);
    const pauses: number[] = [];
    const mailer = vi.fn(async () => ({ ok: true }));
    const runAt = () => new Date("2026-12-17T17:05:00Z");

    const batch1 = await runWebinarReminders({
      config: SECOND_PAYCHECK_WEBINAR,
      store,
      mailer,
      now: runAt,
      maxPerRun: 2,
      pauseMs: 250,
      sleep: async (ms) => {
        pauses.push(ms);
      },
    });
    expect(batch1).toEqual({
      reminder: "day_before",
      due: 5,
      sent: 2,
      failed: 0,
      remaining: 3,
    });
    expect(pauses).toEqual([250]);

    // Simulate hitting the runtime budget after 1 more send
    let elapsedMs = 0;
    const batch2 = await runWebinarReminders({
      config: SECOND_PAYCHECK_WEBINAR,
      store,
      mailer,
      now: () => new Date(Date.parse("2026-12-17T17:10:00Z") + elapsedMs),
      maxPerRun: 10,
      pauseMs: 250,
      maxRuntimeMs: 1000,
      sleep: async () => {
        elapsedMs += 1000;
      },
    });
    expect(batch2).toEqual({
      reminder: "day_before",
      due: 3,
      sent: 1,
      failed: 0,
      remaining: 2,
    });
  });
});

describe("GET /api/cron/webinar-reminders", () => {
  it("rejects missing or wrong CRON_SECRET with 401", async () => {
    const noAuth = await cronRequest("");
    expect(noAuth.status).toBe(401);

    const wrongAuth = await cronRequest("", "Bearer wrong-secret");
    expect(wrongAuth.status).toBe(401);

    vi.stubEnv("CRON_SECRET", "");
    const missingSecret = await cronRequest("", "Bearer ");
    expect(missingSecret.status).toBe(401);
  });

  it("does nothing and returns { ok: true, sending: false } when WEBINAR_REMINDERS is off", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T17:30:00Z"));
    fake.seedRegistration({
      id: "reg-1",
      first_name: "Alice",
      email: "alice@example.test",
      created_at: "2026-12-15T12:00:00Z",
    });

    const res = await cronRequest("", "Bearer synthetic-reminder-cron-secret");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true, sending: false });
    expect(outbox).toHaveLength(0);
    expect(fake.sends).toHaveLength(0);
  });

  it("supports ?dry=1 even when switch is off, returning counts while sending and writing nothing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T17:30:00Z"));
    fake.seedRegistration({
      id: "reg-1",
      first_name: "Alice",
      email: "secret-alice@example.test",
      created_at: "2026-12-15T12:00:00Z",
    });
    fake.seedRegistration({
      id: "reg-2",
      first_name: "Bob",
      email: "secret-bob@example.test",
      created_at: "2026-12-16T12:00:00Z",
    });

    const res = await cronRequest("?dry=1", "Bearer synthetic-reminder-cron-secret");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toEqual({
      ok: true,
      sending: false,
      dry: true,
      reminder: "day_before",
      due: 2,
      sent: 0,
      failed: 0,
      remaining: 2,
    });
    expect(JSON.stringify(body)).not.toContain("@");
    expect(outbox).toHaveLength(0);
    expect(fake.sends).toHaveLength(0);
  });

  it("sends when WEBINAR_REMINDERS=on and never returns email addresses in JSON", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T16:15:00Z"));
    vi.stubEnv("WEBINAR_REMINDERS", " on ");

    fake.seedRegistration({
      id: "reg-1",
      first_name: "Alice",
      email: "private-alice@example.test",
      created_at: "2026-12-15T12:00:00Z",
    });

    const res = await cronRequest("", "Bearer synthetic-reminder-cron-secret");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toEqual({
      ok: true,
      sending: true,
      dry: false,
      reminder: "hour_before",
      due: 1,
      sent: 1,
      failed: 0,
      remaining: 0,
    });
    const rawJson = JSON.stringify(body);
    expect(rawJson).not.toContain("private-alice@example.test");
    expect(rawJson).not.toContain("@");
    expect(outbox).toHaveLength(1);
    expect(outbox[0].to).toEqual(["private-alice@example.test"]);
    expect(outbox[0].subject).toBe("One hour to go");
    expect(outbox[0].tags).toEqual([{ name: "kind", value: "webinar-reminder" }]);
  });
});

describe("GET /api/admin/webinar/reminders/preview", () => {
  it("enforces requireAdmin (401 unauthenticated, 403 non-admin)", async () => {
    hoisted.authResult = { ok: false, status: 401, error: "unauthenticated" };
    const unauth = await previewRequest("?reminder=day_before");
    expect(unauth.status).toBe(401);

    hoisted.authResult = { ok: false, status: 403, error: "admin_only" };
    const forbidden = await previewRequest("?reminder=day_before");
    expect(forbidden.status).toBe(403);
  });

  it("returns 400 for missing or invalid reminder key", async () => {
    const missing = await previewRequest("");
    expect(missing.status).toBe(400);

    const invalid = await previewRequest("?reminder=unknown");
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({
      error: "invalid_reminder",
      allowed: WEBINAR_REMINDER_KEYS,
    });
  });

  it("renders HTML preview for sample person Alex with a fake token and no database access", async () => {
    hoisted.adminClient = null;
    for (const key of WEBINAR_REMINDER_KEYS) {
      const res = await previewRequest(`?reminder=${key}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(res.headers.get("cache-control")).toBe("no-store");
      const html = await res.text();
      expect(html).toContain("<!doctype html>");
      expect(html).toContain("Hi Alex,");
      expect(html).toContain(`/webinar/w/${"0".repeat(64)}`);
      expect(html).toContain("Open your briefing page");
      expect(html).toContain(WEBINAR_EMAIL_RISK_LINE);
      const visibleText = html.replace(/<[^>]+>/g, " ");
      expect(visibleText).not.toMatch(/\blive\b/i);
      expect(html).not.toMatch(/\u2014|&mdash;|&#8212;/i);
    }
  });
});

describe("webinar reminder safety rails", () => {
  const seedPeople = (count: number) => {
    for (let i = 1; i <= count; i++) {
      fake.seedRegistration({
        id: `reg-${i}`,
        first_name: `Person ${i}`,
        email: `person${i}@example.test`,
        created_at: `2026-12-15T12:0${i}:00Z`,
      });
    }
  };

  it("stops sending when the briefing starts in the middle of a run", async () => {
    seedPeople(4);
    const store = supabaseWebinarReminderStore(fake.db);
    const mailer = vi.fn(async () => ({ ok: true }));
    // The run starts 70 s before the start; every pause moves the clock 30 s on.
    let elapsedMs = 0;
    const result = await runWebinarReminders({
      config: SECOND_PAYCHECK_WEBINAR,
      store,
      mailer,
      now: () => new Date(Date.parse("2026-12-18T16:58:50Z") + elapsedMs),
      sleep: async () => {
        elapsedMs += 30_000;
      },
    });
    // Sends at 70 s and 40 s before the start; at 10 s before (inside the 30 s guard) it stops.
    expect(result).toEqual({ reminder: "hour_before", due: 4, sent: 2, failed: 0, remaining: 2 });
    expect(mailer).toHaveBeenCalledTimes(2);
    expect(fake.sends).toHaveLength(2);

    const afterStart = await runWebinarReminders({
      config: SECOND_PAYCHECK_WEBINAR,
      store,
      mailer,
      now: () => new Date("2026-12-18T17:00:00Z"),
      sleep: async () => {},
    });
    expect(afterStart).toEqual({ reminder: null, due: 0, sent: 0, failed: 0, remaining: 0 });
    expect(mailer).toHaveBeenCalledTimes(2);
  });

  it("stops sending a reminder when the next reminder comes due in the middle of a run", async () => {
    seedPeople(3);
    const store = supabaseWebinarReminderStore(fake.db);
    const mailer = vi.fn(async (_mail: { subject: string }) => ({ ok: true }));
    let elapsedMs = 0;
    const result = await runWebinarReminders({
      config: SECOND_PAYCHECK_WEBINAR,
      store,
      mailer,
      // day_before closes at 13:00Z on the day (when morning_of comes due).
      now: () => new Date(Date.parse("2026-12-18T12:59:00Z") + elapsedMs),
      sleep: async () => {
        elapsedMs += 60_000;
      },
    });
    expect(result).toEqual({ reminder: "day_before", due: 3, sent: 1, failed: 0, remaining: 2 });
    expect(mailer.mock.calls.map((call) => call[0].subject)).toEqual([
      'Tomorrow at noon Eastern: The "Second Paycheck" Protocol',
    ]);
  });

  it("a claim left behind by a crashed run is never sent again", async () => {
    seedPeople(2);
    const store = supabaseWebinarReminderStore(fake.db);
    // A run claimed reg-1 and died before the mail went out.
    expect(await store.claimSend("reg-1", "hour_before", "2026-12-18T16:01:00.000Z")).toBe(true);
    expect(await store.claimSend("reg-1", "hour_before", "2026-12-18T16:01:01.000Z")).toBe(false);

    const sentTo: string[] = [];
    const result = await runWebinarReminders({
      config: SECOND_PAYCHECK_WEBINAR,
      store,
      mailer: async (mail) => {
        sentTo.push(mail.to);
        return { ok: true };
      },
      now: () => new Date("2026-12-18T16:05:00Z"),
      sleep: async () => {},
    });
    expect(result).toEqual({ reminder: "hour_before", due: 1, sent: 1, failed: 0, remaining: 0 });
    expect(sentTo).toEqual(["person2@example.test"]);
  });

  it("a mailer that throws is recorded as failed and not retried", async () => {
    seedPeople(1);
    const store = supabaseWebinarReminderStore(fake.db);
    const mailer = vi.fn(async (): Promise<{ ok: boolean }> => {
      throw new Error("socket hang up");
    });
    const deps = { config: SECOND_PAYCHECK_WEBINAR, store, mailer, now: () => new Date("2026-12-18T16:05:00Z"), sleep: async () => {} };
    expect(await runWebinarReminders(deps)).toMatchObject({ sent: 0, failed: 1 });
    expect(fake.sends[0]).toMatchObject({ status: "failed", error: "socket hang up" });
    expect(await runWebinarReminders(deps)).toMatchObject({ due: 0, sent: 0, failed: 0 });
    expect(mailer).toHaveBeenCalledTimes(1);
  });

  it("stops the run after three failed sends in a row and leaves the rest unclaimed", async () => {
    seedPeople(6);
    const store = supabaseWebinarReminderStore(fake.db);
    const mailer = vi.fn(async () => ({ ok: false, error: "resend_500" }));
    const result = await runWebinarReminders({
      config: SECOND_PAYCHECK_WEBINAR,
      store,
      mailer,
      now: () => new Date("2026-12-18T16:05:00Z"),
      sleep: async () => {},
    });
    expect(result).toEqual({ reminder: "hour_before", due: 6, sent: 0, failed: 3, remaining: 3 });
    expect(mailer).toHaveBeenCalledTimes(3);
    expect(fake.sends).toHaveLength(3);
  });

  it("stops the run at the first rate-limit refusal", async () => {
    seedPeople(5);
    const store = supabaseWebinarReminderStore(fake.db);
    let calls = 0;
    const result = await runWebinarReminders({
      config: SECOND_PAYCHECK_WEBINAR,
      store,
      mailer: async () => {
        calls += 1;
        return calls === 2 ? { ok: false, error: "resend_429" } : { ok: true };
      },
      now: () => new Date("2026-12-18T16:05:00Z"),
      sleep: async () => {},
    });
    expect(result).toEqual({ reminder: "hour_before", due: 5, sent: 1, failed: 1, remaining: 3 });
    expect(fake.sends).toHaveLength(2);
  });

  it("the route claims nobody when the mail settings are missing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T16:15:00Z"));
    vi.stubEnv("WEBINAR_REMINDERS", "on");
    vi.stubEnv("RESEND_API_KEY", "");
    seedPeople(2);
    const res = await cronRequest("", "Bearer synthetic-reminder-cron-secret");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, sending: true, error: "email_not_configured" });
    expect(fake.sends).toHaveLength(0);
    expect(outbox).toHaveLength(0);
  });

  it("without the secret nothing is read, written or sent, even with the switch on", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T16:15:00Z"));
    vi.stubEnv("WEBINAR_REMINDERS", "on");
    seedPeople(2);
    hoisted.adminClient = null;
    for (const header of [undefined, "Bearer wrong", "synthetic-reminder-cron-secret"]) {
      const res = await cronRequest("?dry=1", header);
      expect(res.status).toBe(401);
    }
    expect(fake.sends).toHaveLength(0);
    expect(outbox).toHaveLength(0);
  });

  it("the due times are fixed instants (no daylight-saving or local-time dependence)", () => {
    const windows = getWebinarReminderWindows(SECOND_PAYCHECK_WEBINAR);
    expect(windows.map((w) => [w.key, w.dueAtIso, w.closesAtIso])).toEqual([
      ["day_before", "2026-12-17T17:00:00.000Z", "2026-12-18T13:00:00.000Z"],
      ["morning_of", "2026-12-18T13:00:00.000Z", "2026-12-18T16:00:00.000Z"],
      ["hour_before", "2026-12-18T16:00:00.000Z", "2026-12-18T17:00:00.000Z"],
    ]);
    // A start the day after a US clock change still gives exact 24 h / 4 h / 1 h offsets.
    const spring = getWebinarReminderWindows({ startsAtIso: "2027-03-14T16:00:00Z" });
    expect(spring.map((w) => w.dueAtIso)).toEqual([
      "2027-03-13T16:00:00.000Z",
      "2027-03-14T12:00:00.000Z",
      "2027-03-14T15:00:00.000Z",
    ]);
  });

  it("the confirmation email is byte-for-byte what it was before the shell was shared", () => {
    const token = "ab".repeat(32);
    const site = () => "https://chat.robbooker.com";
    const at = new Date("2026-12-15T12:00:00Z");
    const hash = (firstName: string, config: WebinarConfig) =>
      createHash("sha256").update(JSON.stringify(buildWebinarConfirmationEmail(firstName, config, token, site, at))).digest("hex");
    // Hashes taken from the code on main before this change.
    expect(hash("Liz", SECOND_PAYCHECK_WEBINAR)).toBe("daf2a748147ee7fc3b84c9c1580af10ef1ae8aa252d05ff6c0502efed03c81aa");
    expect(hash('Rob & "Friends" <b>', SECOND_PAYCHECK_WEBINAR)).toBe("021c44a6664375af7a475ece37e077b83c90d478f78a3e8f142ec07dfdf03e0c");
    expect(hash("Liz", { ...SECOND_PAYCHECK_WEBINAR, startsAtIso: null, timeLabel: null })).toBe("9daacff4e5c166ad970a5cb58d874bccdecdbe9221c69172db65e7141d7e7732");
  });
});
