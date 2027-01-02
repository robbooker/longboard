import { expect, it, vi } from "vitest";
import { entries, policy, weekly } from "@/content/securityChecks";
import { canReadSecurityChecks, securityChecksFor } from "@/lib/securityChecks";

const publication = vi.hoisted(() => ({ released: false }));
vi.mock("@/content/securityChecks", async importOriginal => {
  const content = await importOriginal<typeof import("@/content/securityChecks")>();
  return {
    ...content,
    get released() { return publication.released; },
  };
});

it("has valid dates in descending order, consistent counts and safe entry text", () => {
  expect(policy.length).toBeGreaterThan(0);
  expect(weekly.length).toBeGreaterThan(0);
  expect(entries.length).toBeGreaterThan(0);
  const privateDetails = /\S+@\S+|\b[\w-]+\.[a-z]{2,}\b|[\\/]|\bpassword\s+for\b/i;
  entries.forEach(({ date, summary, looked, found, fixed, open, note, released }, index) => {
    expect(typeof released).toBe("boolean");
    expect(date).toMatch(/^\d{4}-\d\d-\d\d$/);
    expect(new Date(date).toISOString().slice(0, 10)).toBe(date);
    if (index) expect(date < entries[index - 1].date).toBe(true);
    expect(looked.length).toBeGreaterThan(0);
    for (const count of [found, open]) expect(Number.isSafeInteger(count) && count >= 0).toBe(true);
    expect(fixed.length + open).toBeLessThanOrEqual(found);
    const text = [summary, ...looked, ...fixed.flatMap(fix => [fix.title, fix.detail])];
    if (note !== undefined) text.push(note);
    for (const line of text) {
      expect(line.trim()).not.toBe("");
      expect(line).not.toMatch(privateDetails);
    }
  });
});

it("hides an unreleased page from members and lets admins preview all weeks", () => {
  expect(canReadSecurityChecks(false)).toBe(false);
  expect(securityChecksFor(false)).toBeNull();
  expect(securityChecksFor(true)?.entries).toEqual(entries);
});

it("keeps draft weeks private after the page is released", () => {
  publication.released = true;
  const published = { ...entries[0], date: "2026-12-25", released: true };
  const draft = { ...entries[0], released: false };
  const original = entries.splice(0, entries.length, draft, published);
  try {
    expect(canReadSecurityChecks(false)).toBe(true);
    expect(securityChecksFor(false)?.entries).toEqual([published]);
    expect(securityChecksFor(true)?.entries).toEqual([draft, published]);
  } finally {
    entries.splice(0, entries.length, ...original);
    publication.released = false;
  }
});
