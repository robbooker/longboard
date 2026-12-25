import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PLAIN_ERROR_MESSAGE, plainErrorBody, plainErrorOnly } from "@/lib/plainError";

const RAW = 'duplicate key value violates unique constraint "practice_attempts_pkey"';

afterEach(() => vi.restoreAllMocks());

describe("plain error answers", () => {
  it("gives the caller a code and a plain sentence, and logs the real reason on the server", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const body = plainErrorBody("essays", "fetch_failed", { message: RAW, code: "23505" });
    expect(body).toEqual({ error: "fetch_failed", message: PLAIN_ERROR_MESSAGE });
    expect(JSON.stringify(body)).not.toContain("practice_attempts");
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).toContain("[essays] fetch_failed");
    expect(String(log.mock.calls[0][0])).toContain(RAW);
  });

  it("gives only the plain sentence where the page shows the error field itself", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const body = plainErrorOnly("practice/attempts", "save_failed", new Error(RAW));
    expect(body).toEqual({ error: PLAIN_ERROR_MESSAGE });
    expect(String(log.mock.calls[0][0])).toContain(RAW);
  });

  it("copes with a thrown string or nothing at all, and keeps the log line short", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(plainErrorBody("x", "failed", "boom").message).toBe(PLAIN_ERROR_MESSAGE);
    expect(plainErrorBody("x", "failed", undefined).message).toBe(PLAIN_ERROR_MESSAGE);
    plainErrorBody("x", "failed", new Error("y".repeat(5000)));
    expect(String(log.mock.calls[0][0])).toContain("boom");
    expect(String(log.mock.calls[1][0])).toContain("unknown");
    expect(String(log.mock.calls[2][0]).length).toBeLessThan(600);
  });

  it("the plain sentence has no dash characters or internal names", () => {
    expect(PLAIN_ERROR_MESSAGE).not.toMatch(/[\u2013\u2014]/);
    expect(PLAIN_ERROR_MESSAGE).not.toMatch(/database|supabase|sql/i);
  });
});

// The member routes that used to send the database's own error text back. Each must now answer
// through the plain helper and must not put an error object's message into its answer.
const ROUTES = [
  "app/api/essays/route.ts",
  "app/api/essays/search/route.ts",
  "app/api/equity/history/route.ts",
  "app/api/practice/attempts/route.ts",
  "app/api/talent/profile/route.ts",
  "app/api/notifications/rvol/preference/route.ts",
  "app/api/notifications/rvol/history/route.ts",
  "app/api/boardroom/tasks/route.ts",
  "app/api/boardroom/tasks/[id]/route.ts",
  "app/api/boardroom/tasks/[id]/toggle/route.ts",
  "app/api/boardroom/feature-requests/route.ts",
  "app/api/boardroom/feature-requests/[id]/vote/route.ts",
  "app/api/settings/keys/route.ts",
];

describe("member routes do not send raw error text", () => {
  for (const file of ROUTES) {
    it(file, () => {
      const source = readFileSync(file, "utf8");
      expect(source).toMatch(/plainError(Body|Only)\(/);
      // No `<something>Err.message`, `error.message`, `e.message` or `msg` left in an answer.
      expect(source).not.toMatch(/\b(\w*[eE]rr(or)?|e)\.message\b/);
      expect(source).not.toMatch(/message: msg\b/);
    });
  }
});

// The admin routes (and the invite claim) that used to send the database's or an outside service's
// own error text back. Same rule as the member routes above.
const ADMIN_ROUTES = [
  "app/api/admin/audit/route.ts",
  "app/api/admin/arena/providers/route.ts",
  "app/api/admin/boardroom/stats/route.ts",
  "app/api/admin/boardroom/welcome/route.ts",
  "app/api/admin/bugs/import-slack/route.ts",
  "app/api/admin/bugs/reports/route.ts",
  "app/api/admin/bugs/reports/[id]/route.ts",
  "app/api/admin/invites/route.ts",
  "app/api/admin/invites/[id]/reset/route.ts",
  "app/api/admin/invites/[id]/revoke/route.ts",
  "app/api/admin/invites/accept/route.ts",
  "app/api/admin/invites/bulk-reset/route.ts",
  "app/api/admin/invites/current/route.ts",
  "app/api/admin/morning-email/archive/route.ts",
  "app/api/admin/morning-email/archive/[id]/route.ts",
  "app/api/admin/morning-email/generate/route.ts",
  "app/api/admin/morning-email/research/route.ts",
  "app/api/admin/morning-email/scan/route.ts",
  "app/api/admin/signup-requests/route.ts",
  "app/api/admin/signup-requests/[id]/route.ts",
  "app/api/admin/users/route.ts",
  "app/api/admin/users/[id]/route.ts",
  "app/api/admin/users/[id]/role/route.ts",
  "app/api/admin/users/[id]/suspension/route.ts",
  "app/api/codex/tasks/route.ts",
  "app/api/codex/tasks/[id]/route.ts",
  "app/api/command2/rvol-diagnostics/route.ts",
  "app/api/invites/claim/route.ts",
  "lib/admin/boardroomCrud.ts",
  "lib/arena/agents-store.ts",
];

describe("admin routes do not send raw error text", () => {
  for (const file of ADMIN_ROUTES) {
    it(file, () => {
      const source = readFileSync(file, "utf8");
      expect(source).toMatch(/plainError(Body|Only)\(/);
      expect(source).not.toMatch(/\b(\w*[eE]rr(or)?|e\d?)\.message\b/);
      expect(source).not.toMatch(/\$\{msg\d?\}|message: msg\b|error: msg\b/);
    });
  }

  it("the kill switch and the voice sample keep the real reason in the log only", () => {
    const killSwitch = readFileSync("app/api/settings/kill-switch/route.ts", "utf8");
    expect(killSwitch).toMatch(/plainErrorBody\("settings\/kill-switch", "update_failed", updateErr\)/);
    expect(killSwitch).not.toMatch(/message: \w+\.message/);
    const voice = readFileSync("lib/arena/generate-voice-sample.ts", "utf8");
    expect(voice).not.toMatch(/error: `[^`]*\$\{err/);
  });
});
