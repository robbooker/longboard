import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// The Settings "kill switch" is removed. It said it would block every order, but the only code that
// read it was the two old order routes, retired with the old /alpaca and /tradezero pages. The
// Trading Desk never read it, so it was a control that claimed to stop trading and stopped nothing.
// It must not come back as a switch that is shown but not enforced. The stored setting and its
// history stay in the database, and the admin audit page still lists the past flips.

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.posix.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}

describe("the Settings kill switch is removed", () => {
  it("has no toggle, no route and no helper left", () => {
    for (const gone of ["components/KillSwitchToggle.tsx", "app/api/settings/kill-switch/route.ts", "app/api/settings/kill-switch", "lib/killSwitch.ts"]) expect(existsSync(gone), gone).toBe(false);
  });

  it("is not on the Settings page any more, heading and wording included", () => {
    for (const file of ["app/settings/SettingsClient.tsx", "app/settings/page.tsx"]) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/kill.?switch/i);
      expect(source, file).not.toMatch(/Danger Zone/i);
      expect(source, file).not.toMatch(/DISABLE_ORDER_SUBMISSION|disableOrderSubmission/);
    }
  });

  it("nothing in the app calls the removed route, imports the removed files or reads the old setting", () => {
    const removed = /settings\/kill-switch|KillSwitchToggle|lib\/killSwitch|isOrderSubmissionEnabled|getKillSwitchState|DISABLE_ORDER_SUBMISSION|order_submission_enabled/;
    const sources = ["app", "components", "lib", "relay"].flatMap(filesUnder).filter((file) => /\.(ts|tsx|mjs|js)$/.test(file) && !file.includes("/__tests__/") && !file.includes("/node_modules/"));
    expect(sources.filter((file) => removed.test(readFileSync(file, "utf8")))).toEqual([]);
  });

  it("keeps the past flips on the admin audit page", () => {
    expect(readFileSync("app/api/admin/audit/route.ts", "utf8")).toContain('.from("app_settings_history")');
    expect(readFileSync("app/admin/audit/AuditClient.tsx", "utf8")).toContain("/api/admin/audit?type=kill_switch");
  });
});
