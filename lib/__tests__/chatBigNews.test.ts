import { afterEach, expect, it, vi } from "vitest";
import { chooseNews, newsAction, newsDay, newsWrite, type NewsRow } from "@/lib/chatBigNews";

const fields = {
  title: "Guide",
  line: "Read the guide",
  button: "Open",
  href: "/chat?page=grok-bot",
  audience: "everyone" as const,
  media: null,
  last_day: "2027-03-14",
};
const id = "10000000-0000-4000-8000-000000000001";
const row: NewsRow = { ...fields, id, shown_at: "2027-03-01" };
const member = { access: { admin: false, longboard: true, shortscout: false } };
const admin = { access: { ...member.access, admin: true } };
const pick = (item: NewsRow | null, viewer = member, seen = false) =>
  chooseNews(item, viewer, seen, fields.last_day);
afterEach(() => vi.unstubAllEnvs());
it("returns only public fields through the last New York day", () => {
  expect(pick(null)).toBeNull();
  expect(pick({ ...row, shown_at: null })).toBeNull();
  expect(pick({ ...row, last_day: "2027-03-13" })).toBeNull();
  expect(pick(row)).toEqual({
    id,
    title: "Guide",
    line: fields.line,
    button: "Open",
    href: fields.href,
    media: null,
  });
  expect(newsDay(7, new Date("2027-03-08T04:30Z"))).toBe("2027-03-14");
});
it("applies Your Bot access, admin and human account rules", () => {
  const bot = { ...row, audience: "bot" as const };
  vi.stubEnv("BRING_AI_AUDIENCE", "admins");
  expect(pick(bot)).toBeNull();
  expect(pick(bot, admin)).toBeTruthy();
  vi.stubEnv("BRING_AI_AUDIENCE", "members");
  expect(pick(bot)).toBeTruthy();
  expect(pick({ ...row, audience: "admins" })).toBeNull();
  expect(pick({ ...row, audience: "admins" }, admin)).toBeTruthy();
  for (const extra of [
    { apiToken: true },
    { agent: {} },
    { access: { ...admin.access, botRooms: ["main"] } },
  ])
    expect(pick(row, { ...admin, ...extra })).toBeNull();
});
it("never offers a seen id twice, including after edits or another showing", () => {
  for (const action of ["open", "close"]) {
    expect(newsAction.safeParse({ id, action }).success).toBe(true);
    expect(pick({ ...row, title: "Changed", shown_at: "2027-03-13" }, member, true)).toBeNull();
  }
  for (const input of [
    { id, action: "open", account_id: id },
    { id, action: "other" },
    { action: "close" },
    null,
  ])
    expect(newsAction.safeParse(input).success).toBe(false);
});
it("checks every field and permits only chat and TV pages here, and local media", () => {
  const valid = (change: object) =>
    newsWrite.safeParse({ action: "save", id: null, fields: { ...fields, ...change } }).success;
  for (const media of [null, "/chat/one/two.jpg", "/chat/a.webp", "/chat/a.png", "/chat/a.mp4"])
    expect(valid({ media })).toBe(true);
  for (const href of ["/chat", "/chat?room=club", "/chat/club-reports/x", "/tv", "/tv/closing-bell/2026-12-30"])
    expect(valid({ href })).toBe(true);
  for (const change of [
    { title: " " },
    { title: "x".repeat(61) },
    { line: "x".repeat(141) },
    { button: "x".repeat(25) },
    { audience: "all" },
    { last_day: "2027-02-29" },
    { href: "//chat" },
    { href: "/chat/../admin" },
    { href: "/chat/%2e%2e/admin" },
    { href: "/chatty" },
    { href: "/tvs" },
    { href: "/tv/../admin" },
    { href: "//tv/x" },
    { href: "https://tv.robbooker.com/" },
    { media: "/chat/../file.jpg" },
    { media: "/chat/test.svg" },
    { media: "/other.png" },
    { shown_at: "today" },
  ])
    expect(valid(change)).toBe(false);
});
