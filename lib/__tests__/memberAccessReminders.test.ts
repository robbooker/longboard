import { describe, expect, it } from "vitest";
import {
  ACCESS_REMINDER_COPY,
  ACCESS_REMINDERS_START_ISO,
  accessReminderEmail,
  decideAccessReminder,
  isAccessRemindersEnabled,
  runAccessReminders,
  type AccessReminderKey,
  type AccessReminderRow,
  type AccessReminderStore,
} from "@/lib/members/accessReminders";
import type { Mail } from "@/lib/members/welcome";

const HOUR = 3_600_000;
// 2026-12-28 is a Monday (after the 12-18 launch); 15:00 UTC = 10 AM Eastern (outside quiet hours).
const NOON = Date.parse("2026-12-28T15:00:00Z");
const ago = (hours: number, from = NOON) => new Date(from - hours * HOUR).toISOString();

type Purchase = { id: string; person_id: string; created_at: string; product_key: string; livemode: boolean; status: string; refunded: boolean; canceled: boolean; parent: string | null };
type Person = { id: string; email: string; name: string | null; chat_account_id: string | null };

function memoryStore(init: { people: Person[]; purchases: Purchase[]; longboard?: string[]; noAccess?: string[]; rows?: AccessReminderRow[]; visits?: Record<string, number[]> }) {
  const people = new Map(init.people.map((p) => [p.id, { ...p }]));
  const rows: (AccessReminderRow & { error?: string; token_hash?: string })[] = [...(init.rows ?? [])];
  const tokens: { person_id: string; token_hash: string; expires_at: string }[] = [];
  /** Club room opens on record, per person (any of their accounts). */
  const visits = new Map<string, number[]>(Object.entries(init.visits ?? {}));
  const qualifies = (p: Purchase) => p.product_key === "booker-stock-club" && p.livemode && p.status === "paid" && !p.refunded && !p.canceled && p.parent === null;
  const store: AccessReminderStore = {
    async candidates(since) {
      return init.purchases
        .filter((p) => qualifies(p) && Date.parse(p.created_at) > since.getTime())
        .flatMap((p) => {
          const person = people.get(p.person_id);
          return person ? [{ purchaseId: p.id, purchasedAt: p.created_at, person: { ...person } }] : [];
        });
    },
    async reminders(ids) {
      return rows.filter((r) => ids.includes(r.person_id)).map((r) => ({ person_id: r.person_id, reminder_key: r.reminder_key, sent_at: r.sent_at, status: r.status }));
    },
    async person(id) {
      const p = people.get(id);
      return p ? { ...p } : null;
    },
    async clubVisits(ids, since) {
      const out = new Map<string, string>();
      for (const id of ids) {
        const last = Math.max(...(visits.get(id) ?? []).filter((t) => t >= since.getTime()));
        if (Number.isFinite(last)) out.set(id, new Date(last).toISOString());
      }
      return out;
    },
    async purchaseQualifies(id) {
      const p = init.purchases.find((x) => x.id === id);
      return Boolean(p && qualifies(p));
    },
    async isLongboardEmail(email) {
      return (init.longboard ?? []).includes(email);
    },
    async hasAccess(email) {
      return !(init.noAccess ?? []).includes(email);
    },
    async claim(row) {
      if (rows.some((r) => r.person_id === row.person_id && r.reminder_key === row.reminder_key)) return false;
      rows.push({ person_id: row.person_id, reminder_key: row.reminder_key, sent_at: row.sent_at, status: "sent", token_hash: row.token_hash ?? undefined });
      return true;
    },
    async markFailed(personId, key, error) {
      const r = rows.find((x) => x.person_id === personId && x.reminder_key === key);
      if (r) Object.assign(r, { status: "failed", error });
    },
    async insertToken(row) {
      tokens.push({ person_id: row.person_id, token_hash: row.token_hash, expires_at: row.expires_at });
    },
  };
  const visit = (id: string, atMs: number) => visits.set(id, [...(visits.get(id) ?? []), atMs]);
  return { store, rows, tokens, people, visit };
}

const person = (id: string, linked = false): Person => ({ id, email: `${id}@example.test`, name: "Sam", chat_account_id: linked ? `acct-${id}` : null });
const purchase = (id: string, personId: string, hoursAgo: number, extra: Partial<Purchase> = {}): Purchase => ({
  id,
  person_id: personId,
  created_at: ago(hoursAgo),
  product_key: "booker-stock-club",
  livemode: true,
  status: "paid",
  refunded: false,
  canceled: false,
  parent: null,
  ...extra,
});

function recordingMailer(ok = true) {
  const sent: Mail[] = [];
  return { sent, mailer: async (mail: Mail) => (sent.push(mail), ok ? { ok: true } : { ok: false, error: "resend_500" }) };
}

const run = (store: AccessReminderStore, nowMs: number, mailer?: (m: Mail) => Promise<{ ok: boolean; error?: string }>, extra: { dry?: boolean; limit?: number } = {}) =>
  runAccessReminders({ store, now: () => new Date(nowMs), mailer, ...extra });

describe("decideAccessReminder", () => {
  const now = NOON;
  const at = (hours: number) => now - hours * HOUR;
  it("waits until 24 hours after the purchase", () => {
    expect(decideAccessReminder({ purchasedAtMs: at(23.9), lastClubAtMs: null, rows: [] }, now)).toEqual({ due: null, reason: "too_new" });
    expect(decideAccessReminder({ purchasedAtMs: at(24), lastClubAtMs: null, rows: [] }, now)).toEqual({ due: "access_1" });
  });
  it("never reminds someone who opened the club after buying", () => {
    expect(decideAccessReminder({ purchasedAtMs: at(30), lastClubAtMs: at(29), rows: [] }, now)).toEqual({ due: null, reason: "visited" });
    expect(decideAccessReminder({ purchasedAtMs: at(30), lastClubAtMs: at(30), rows: [] }, now)).toEqual({ due: null, reason: "visited" });
    expect(decideAccessReminder({ purchasedAtMs: at(50), lastClubAtMs: at(10), rows: [{ reminder_key: "access_1", sent_at: ago(26) }] }, now)).toEqual({ due: null, reason: "visited" });
  });
  it("a club visit before the purchase does not count", () => {
    expect(decideAccessReminder({ purchasedAtMs: at(30), lastClubAtMs: at(30.01), rows: [] }, now)).toEqual({ due: "access_1" });
    expect(decideAccessReminder({ purchasedAtMs: at(50), lastClubAtMs: at(400), rows: [{ reminder_key: "access_1", sent_at: ago(26) }] }, now)).toEqual({ due: "access_2" });
  });
  it("sends 02 at 48 hours once 01 went out a day before", () => {
    expect(decideAccessReminder({ purchasedAtMs: at(47), lastClubAtMs: null, rows: [{ reminder_key: "access_1", sent_at: ago(23) }] }, now)).toEqual({ due: null, reason: "waiting" });
    expect(decideAccessReminder({ purchasedAtMs: at(48), lastClubAtMs: null, rows: [{ reminder_key: "access_1", sent_at: ago(24) }] }, now)).toEqual({ due: "access_2" });
  });
  it("a buyer already past 48 hours gets 01 now and 02 only a day later", () => {
    expect(decideAccessReminder({ purchasedAtMs: at(60), lastClubAtMs: null, rows: [] }, now)).toEqual({ due: "access_1" });
    expect(decideAccessReminder({ purchasedAtMs: at(60), lastClubAtMs: null, rows: [{ reminder_key: "access_1", sent_at: ago(1) }] }, now)).toEqual({ due: null, reason: "waiting" });
    expect(decideAccessReminder({ purchasedAtMs: at(84), lastClubAtMs: null, rows: [{ reminder_key: "access_1", sent_at: ago(24) }] }, now)).toEqual({ due: "access_2" });
  });
  it("at most two: nothing after 02", () => {
    expect(decideAccessReminder({ purchasedAtMs: at(100), lastClubAtMs: null, rows: [{ reminder_key: "access_1", sent_at: ago(52) }, { reminder_key: "access_2", sent_at: ago(28) }] }, now)).toEqual({ due: null, reason: "done" });
  });
  it("no backlog: 01 never goes to a purchase older than 7 days, 02 not long after 01", () => {
    expect(decideAccessReminder({ purchasedAtMs: at(7 * 24 + 1), lastClubAtMs: null, rows: [] }, now)).toEqual({ due: null, reason: "too_old" });
    expect(decideAccessReminder({ purchasedAtMs: at(7 * 24), lastClubAtMs: null, rows: [] }, now)).toEqual({ due: "access_1" });
    expect(decideAccessReminder({ purchasedAtMs: at(200), lastClubAtMs: null, rows: [{ reminder_key: "access_1", sent_at: ago(73) }] }, now)).toEqual({ due: null, reason: "too_old" });
  });
  it("a failed 01 still counts as tried: 02 follows on schedule, never a second 01", () => {
    expect(decideAccessReminder({ purchasedAtMs: at(30), lastClubAtMs: null, rows: [{ reminder_key: "access_1", sent_at: ago(6) }] }, now)).toEqual({ due: null, reason: "waiting" });
  });
});

describe("launch start (Liz, 12-18)", () => {
  const START = Date.parse(ACCESS_REMINDERS_START_ISO);
  it("is the premiere, noon Eastern on 12-18", () => {
    expect(ACCESS_REMINDERS_START_ISO).toBe("2026-12-18T17:00:00Z");
  });
  it("purchases before the launch never qualify; at or after it they do", () => {
    const now = START + 30 * HOUR;
    expect(decideAccessReminder({ purchasedAtMs: START - 1, lastClubAtMs: null, rows: [] }, now)).toEqual({ due: null, reason: "before_launch" });
    expect(decideAccessReminder({ purchasedAtMs: START, lastClubAtMs: null, rows: [] }, now)).toEqual({ due: "access_1" });
  });
  it("pre-launch buyers from Dec 14, 15 and 17 get nothing; a buyer after the launch does", async () => {
    const now = Date.parse("2026-12-19T16:00:00Z"); // 11 AM Eastern, Dec 19
    const iso = (s: string) => ({ created_at: s });
    const { store } = memoryStore({
      people: [person("dec14"), person("dec15"), person("dec17"), person("justBefore"), person("launch")],
      purchases: [
        { ...purchase("p1", "dec14", 0), ...iso("2026-12-14T18:00:00Z") },
        { ...purchase("p2", "dec15", 0), ...iso("2026-12-15T18:00:00Z") },
        { ...purchase("p3", "dec17", 0), ...iso("2026-12-17T18:00:00Z") },
        { ...purchase("p4", "justBefore", 0), ...iso("2026-12-18T16:59:59Z") },
        { ...purchase("p5", "launch", 0), ...iso("2026-12-18T17:00:00Z") },
      ],
    });
    const { sent, mailer } = recordingMailer();
    const dry = await run(store, now, mailer, { dry: true });
    expect(dry.due).toEqual({ access_1: 0, access_2: 0 }); // the launch buyer is 23 hours in
    const result = await run(store, now + 2 * HOUR, mailer);
    expect(result.sent).toEqual({ access_1: 1, access_2: 0 });
    expect(sent.map((m) => m.to)).toEqual(["launch@example.test"]);
    // A day later still only the launch buyer (now Reminder 02).
    await run(store, now + 26 * HOUR, mailer);
    expect(sent.map((m) => m.to)).toEqual(["launch@example.test", "launch@example.test"]);
  });
  it("an earlier purchase before the launch does not set the timing of a later one", async () => {
    const { store } = memoryStore({
      people: [person("again")],
      purchases: [{ ...purchase("p1", "again", 0), created_at: "2026-12-16T15:00:00Z" }, { ...purchase("p2", "again", 0), created_at: "2026-12-19T15:00:00Z" }],
    });
    const { sent, mailer } = recordingMailer();
    await run(store, Date.parse("2026-12-20T14:00:00Z"), mailer); // 23 hours after the later purchase
    expect(sent).toHaveLength(0);
    await run(store, Date.parse("2026-12-20T15:00:00Z"), mailer);
    expect(sent).toHaveLength(1);
  });
});

describe("runAccessReminders", () => {
  it("sends 01 only to buyers 24h+ after purchase with no club visit since, with a fresh one-tap link", async () => {
    const { store, tokens, rows } = memoryStore({
      people: [person("new"), person("visited", true), person("fresh")],
      purchases: [purchase("p1", "new", 25), purchase("p2", "visited", 25), purchase("p3", "fresh", 3)],
      visits: { visited: [Date.parse(ago(24))] },
    });
    const { sent, mailer } = recordingMailer();
    const result = await run(store, NOON, mailer);
    expect(result.sent).toEqual({ access_1: 1, access_2: 0 });
    expect(result.visited).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("new@example.test");
    expect(sent[0].subject).toBe("Here’s your key to the Booker Stock Club.");
    expect(sent[0].fromName).toBe("Booker Stock Club");
    expect(sent[0].idempotencyKey).toBe("access-reminder-access_1-new");
    expect(tokens).toHaveLength(1);
    expect(tokens[0].person_id).toBe("new");
    expect(rows[0].token_hash).toBe(tokens[0].token_hash);
    const link = sent[0].text.match(/Open the Booker Stock Club: (\S+)/)?.[1] ?? "";
    expect(link).toMatch(/\/join\/club\/welcome\?t=[A-Za-z0-9_-]{43}$/);
    expect(Date.parse(tokens[0].expires_at) - NOON).toBe(7 * 24 * HOUR);
  });

  it("an existing chat account with no club visit since buying is reminded; its one-tap link signs that account in", async () => {
    // Had a chat account before buying (the webinar door) and opened the club only before the purchase.
    const { store, tokens } = memoryStore({
      people: [person("door", true)],
      purchases: [purchase("p1", "door", 30)],
      visits: { door: [Date.parse(ago(31)), Date.parse(ago(300))] },
    });
    const { sent, mailer } = recordingMailer();
    const result = await run(store, NOON, mailer);
    expect(result.sent.access_1).toBe(1);
    expect(sent[0].text).toMatch(/\/join\/club\/welcome\?t=[A-Za-z0-9_-]{43}/);
    expect(tokens.map((t) => t.person_id)).toEqual(["door"]);
  });

  it("a Rob Booker account with no club visit since buying gets the welcome's sign-in-with-your-account link", async () => {
    const { store, tokens, rows } = memoryStore({ people: [person("lb")], purchases: [purchase("p1", "lb", 30)], longboard: ["lb@example.test"] });
    const { sent, mailer } = recordingMailer();
    await run(store, NOON, mailer);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("Open the Booker Stock Club: https://chat.robbooker.com/login?next=%2Fchat%3Froom%3Dclub");
    expect(sent[0].text).not.toContain("valid for seven days");
    expect(tokens).toHaveLength(0);
    expect(rows[0].token_hash).toBeUndefined();
  });

  it("an existing account that opened the club after buying gets nothing", async () => {
    const { store } = memoryStore({
      people: [person("door", true), person("lb")],
      purchases: [purchase("p1", "door", 30), purchase("p2", "lb", 30)],
      longboard: ["lb@example.test"],
      visits: { door: [Date.parse(ago(29))], lb: [Date.parse(ago(2))] },
    });
    const { sent, mailer } = recordingMailer();
    const result = await run(store, NOON, mailer);
    expect(result.visited).toBe(2);
    expect(sent).toHaveLength(0);
  });

  it("excludes refunded, canceled, test-mode, other products and add-ons", async () => {
    const { store } = memoryStore({
      people: ["a", "b", "c", "d", "e"].map((id) => person(id)),
      purchases: [
        purchase("p1", "a", 30, { refunded: true, status: "refunded" }),
        purchase("p2", "b", 30, { canceled: true }),
        purchase("p3", "c", 30, { livemode: false }),
        purchase("p4", "d", 30, { product_key: "bsc-inner-circle" }),
        purchase("p5", "e", 30, { parent: "p0" }),
      ],
    });
    const { sent, mailer } = recordingMailer();
    const result = await run(store, NOON, mailer);
    expect(result.due).toEqual({ access_1: 0, access_2: 0 });
    expect(sent).toHaveLength(0);
  });

  it("runs the full sequence: 01 at 24h, 02 at 48h, then nothing more", async () => {
    const buy = NOON - 24 * HOUR;
    const { store, rows } = memoryStore({ people: [person("a")], purchases: [{ ...purchase("p1", "a", 0), created_at: new Date(buy).toISOString() }] });
    const { sent, mailer } = recordingMailer();
    await run(store, NOON, mailer);
    await run(store, NOON + 15 * 60_000, mailer);
    await run(store, NOON + 23 * HOUR, mailer);
    expect(sent.map((m) => m.subject)).toEqual(["Here’s your key to the Booker Stock Club."]);
    await run(store, NOON + 24 * HOUR, mailer);
    await run(store, NOON + 24 * HOUR + 15 * 60_000, mailer);
    await run(store, NOON + 72 * HOUR, mailer);
    expect(sent.map((m) => m.subject)).toEqual(["Here’s your key to the Booker Stock Club.", "Need a little help getting in?"]);
    expect(rows.map((r) => r.reminder_key)).toEqual(["access_1", "access_2"]);
  });

  it("go-live: buyers already past 24h (or 48h) get 01 at the first send, 02 no sooner than 24h after it, never both within 24h", async () => {
    // Go-live at NOON (10 AM Eastern): three never-signed-in buyers, 30, 60 and 70 hours past their purchase.
    const { store, rows, visit } = memoryStore({
      people: [person("past24"), person("past48"), person("signsIn")],
      purchases: [purchase("p1", "past24", 30), purchase("p2", "past48", 60), purchase("p3", "signsIn", 70)],
    });
    const sends = new Map<string, { at: number; subject: string }[]>();
    let clock = NOON;
    const mailer = async (mail: Mail) => {
      sends.set(mail.to, [...(sends.get(mail.to) ?? []), { at: clock, subject: mail.subject }]);
      return { ok: true };
    };
    // The cron every 15 minutes for three days (quiet-hours runs send nothing).
    for (; clock <= NOON + 72 * HOUR; clock += 15 * 60_000) {
      await run(store, clock, mailer);
      // One of them signs in three hours after their 01.
      if (clock === NOON + 3 * HOUR) visit("signsIn", clock);
    }
    const first = "Here’s your key to the Booker Stock Club.";
    const second = "Need a little help getting in?";
    for (const id of ["past24", "past48", "signsIn"]) expect(sends.get(`${id}@example.test`)![0]).toEqual({ at: NOON, subject: first });
    for (const id of ["past24", "past48"]) {
      const [one, two, ...more] = sends.get(`${id}@example.test`)!;
      expect(two.subject).toBe(second);
      expect(two.at - one.at).toBeGreaterThanOrEqual(24 * HOUR);
      expect(more).toEqual([]);
    }
    // Opened the club after 01: no 02, ever.
    expect(sends.get("signsIn@example.test")).toHaveLength(1);
    expect(rows.filter((r) => r.person_id === "signsIn").map((r) => r.reminder_key)).toEqual(["access_1"]);
  });

  it("stops as soon as they open the club", async () => {
    const { store, visit } = memoryStore({ people: [person("a")], purchases: [purchase("p1", "a", 25)] });
    const { sent, mailer } = recordingMailer();
    await run(store, NOON, mailer);
    visit("a", NOON + HOUR);
    const later = await run(store, NOON + 24 * HOUR, mailer);
    expect(sent).toHaveLength(1);
    expect(later.visited).toBe(1);
    expect(later.due.access_2).toBe(0);
  });

  it("checks for a club visit again right before sending (opened it after the list was read)", async () => {
    const { store, visit } = memoryStore({ people: [person("a")], purchases: [purchase("p1", "a", 25)] });
    const realVisits = store.clubVisits.bind(store);
    let calls = 0;
    store.clubVisits = async (ids, since) => {
      if (++calls === 2) visit("a", NOON);
      return realVisits(ids, since);
    };
    const { sent, mailer } = recordingMailer();
    const result = await run(store, NOON, mailer);
    expect(result.due.access_1).toBe(1);
    expect(result.skipped).toBe(1);
    expect(sent).toHaveLength(0);
  });

  it("skips at send time when access ended or the purchase was refunded", async () => {
    const purchases = [purchase("p1", "a", 25), purchase("p2", "b", 25)];
    const { store } = memoryStore({ people: [person("a"), person("b")], purchases, noAccess: ["a@example.test"] });
    const realQualifies = store.purchaseQualifies.bind(store);
    store.purchaseQualifies = async (id) => {
      if (id === "p2") purchases[1].refunded = true;
      return realQualifies(id);
    };
    const { sent, mailer } = recordingMailer();
    const result = await run(store, NOON, mailer);
    expect(result.skipped).toBe(2);
    expect(sent).toHaveLength(0);
  });

  it("is idempotent: overlapping runs and repeats send each reminder once", async () => {
    const { store } = memoryStore({ people: [person("a"), person("b")], purchases: [purchase("p1", "a", 25), purchase("p2", "b", 30)] });
    const { sent, mailer } = recordingMailer();
    await Promise.all([run(store, NOON, mailer), run(store, NOON, mailer)]);
    await run(store, NOON + HOUR, mailer);
    expect(sent.map((m) => m.to).sort()).toEqual(["a@example.test", "b@example.test"]);
  });

  it("one reminder per member even with two qualifying purchases (timed from the first)", async () => {
    const { store } = memoryStore({ people: [person("a")], purchases: [purchase("p1", "a", 30), purchase("p2", "a", 2)] });
    const { sent, mailer } = recordingMailer();
    await run(store, NOON, mailer);
    expect(sent).toHaveLength(1);
  });

  it("a failed send is recorded and never retried as 01", async () => {
    const { store, rows } = memoryStore({ people: [person("a")], purchases: [purchase("p1", "a", 25)] });
    const failing = recordingMailer(false);
    const first = await run(store, NOON, failing.mailer);
    expect(first.failed).toBe(1);
    expect(rows[0]).toMatchObject({ reminder_key: "access_1", status: "failed" });
    const ok = recordingMailer();
    await run(store, NOON + HOUR, ok.mailer);
    expect(ok.sent).toHaveLength(0);
  });

  it("quiet hours: nothing sent 9 PM to 8 AM Eastern; the dry run still counts", async () => {
    const make = () => memoryStore({ people: [person("a")], purchases: [{ ...purchase("p1", "a", 0), created_at: "2026-12-27T00:00:00Z" }] });
    const { sent, mailer } = recordingMailer();
    for (const iso of ["2026-12-29T02:00:00Z" /* 9 PM ET */, "2026-12-29T12:59:00Z" /* 7:59 AM ET */]) {
      const result = await run(make().store, Date.parse(iso), mailer);
      expect(result.quietHours).toBe(true);
      expect(result.sent.access_1).toBe(0);
    }
    expect(sent).toHaveLength(0);
    const dry = await run(make().store, Date.parse("2026-12-29T03:00:00Z"), mailer, { dry: true });
    expect(dry).toMatchObject({ quietHours: true, due: { access_1: 1, access_2: 0 } });
    const morning = await run(make().store, Date.parse("2026-12-29T13:00:00Z") /* 8 AM ET */, mailer);
    expect(morning.sent.access_1).toBe(1);
  });

  it("dry run sends and writes nothing", async () => {
    const { store, rows, tokens } = memoryStore({
      people: [person("a"), person("b")],
      purchases: [purchase("p1", "a", 25), purchase("p2", "b", 50)],
      rows: [{ person_id: "b", reminder_key: "access_1", sent_at: ago(25), status: "sent" }],
    });
    const { sent, mailer } = recordingMailer();
    const result = await run(store, NOON, mailer, { dry: true });
    expect(result.due).toEqual({ access_1: 1, access_2: 1 });
    expect(sent).toHaveLength(0);
    expect(rows).toHaveLength(1);
    expect(tokens).toHaveLength(0);
  });

  it("respects the batch size and leaves the rest for the next run", async () => {
    const ids = ["a", "b", "c"];
    const { store } = memoryStore({ people: ids.map((id) => person(id)), purchases: ids.map((id, i) => purchase(`p${i}`, id, 25 + i)) });
    const { sent, mailer } = recordingMailer();
    const first = await run(store, NOON, mailer, { limit: 2 });
    expect(first.leftForNextRun).toBe(1);
    await run(store, NOON + 15 * 60_000, mailer, { limit: 2 });
    expect(sent).toHaveLength(3);
  });
});

describe("access reminder emails", () => {
  const link = "https://chat.example.test/join/club/welcome?t=" + "A".repeat(43);
  it.each(["access_1", "access_2"] as AccessReminderKey[])("%s carries Liz's words, the button and the sign-off", (key) => {
    const mail = accessReminderEmail(key, link);
    const copy = ACCESS_REMINDER_COPY[key];
    expect(mail.subject).toBe(copy.subject);
    expect(mail.html).toContain("Open the Booker Stock Club &rarr;");
    expect(mail.html).toContain(`href="${link}"`);
    expect(mail.html).toContain("I love the heck out of you,<br><br>Rob");
    expect(mail.text).toContain("I love the heck out of you,\n\nRob");
    expect(mail.fromName).toBe("Booker Stock Club");
    expect(mail.headers).toBeUndefined();
  });
  it("Reminder 01: Liz's copy", () => {
    const mail = accessReminderEmail("access_1", link);
    expect(mail.text).toContain("I’m excited to have you in the Booker Stock Club!");
    expect(mail.html).toContain("I&rsquo;m excited to have you in the <strong>Booker Stock Club!</strong>");
    expect(mail.text).toContain("Here’s a link that’ll take you right in.");
    expect(mail.text).toContain("I’d start with the Booker Stock Club room. That’s where I post the #1 stock I’m watching every trading morning.");
    expect(mail.html).toContain("I&rsquo;ve got a few cool things waiting for you inside.");
  });
  it("Reminder 02: Liz's copy", () => {
    const mail = accessReminderEmail("access_2", link);
    expect(mail.subject).toBe("Need a little help getting in?");
    expect(mail.html).toContain("I want to make sure you can get into the <strong>Booker Stock Club</strong> without any trouble.");
    expect(mail.text).toContain("Here’s a fresh link that’ll take you right in.");
    expect(mail.text).toContain("If you’re having any trouble getting in, just send an email to support@robbooker.com and we’ll help you out.");
    expect(mail.html).toContain("Here&rsquo;s a fresh link to the Booker Stock Club.");
  });
});

describe("isAccessRemindersEnabled", () => {
  it("is off unless exactly on", () => {
    expect(isAccessRemindersEnabled(undefined)).toBe(false);
    expect(isAccessRemindersEnabled("")).toBe(false);
    expect(isAccessRemindersEnabled("true")).toBe(false);
    expect(isAccessRemindersEnabled("on")).toBe(true);
    expect(isAccessRemindersEnabled(" ON ")).toBe(true);
  });
});
