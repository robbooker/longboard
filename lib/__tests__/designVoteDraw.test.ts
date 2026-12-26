import { describe, expect, it } from "vitest";
import { DRAW_ENTERED_MESSAGE, drawWinners, eligibleEntries, readEntryForm, type DrawEntry } from "../designVote/draw";
import { DESIGN_VOTER_COOKIE_OPTIONS, designVoteLimitHash, newVoter, voterCookieValue, voterFromCookie } from "../designVote/voter";

describe("design vote: the voter cookie", () => {
  const SECRET = "synthetic-secret-one";

  it("a new voter is a random id the server signed, and nothing else", () => {
    const one = newVoter(SECRET);
    const two = newVoter(SECRET);
    expect(one?.voterId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(one?.voterId).not.toBe(two?.voterId);
    expect(one?.cookie.startsWith(`${one?.voterId}.`)).toBe(true);
    expect(voterFromCookie(one?.cookie, SECRET)).toBe(one?.voterId);
  });

  it("is httpOnly, Secure, SameSite=Lax, and sent only to the vote's routes", () => {
    expect(DESIGN_VOTER_COOKIE_OPTIONS).toMatchObject({ httpOnly: true, secure: true, sameSite: "lax", path: "/api/design-vote" });
  });

  it("refuses a made-up id, a changed id, a changed signature and another server's cookie", () => {
    const voter = newVoter(SECRET) as { voterId: string; cookie: string };
    const made = "11111111-1111-4111-8111-111111111111";
    expect(voterFromCookie(made, SECRET)).toBeNull();
    expect(voterFromCookie(`${made}.`, SECRET)).toBeNull();
    expect(voterFromCookie(`${made}.${voter.cookie.split(".")[1]}`, SECRET)).toBeNull();
    expect(voterFromCookie(`${voter.cookie}x`, SECRET)).toBeNull();
    expect(voterFromCookie(voterCookieValue(made, "another-secret") ?? "", SECRET)).toBeNull();
    for (const junk of [undefined, "", ".", "not-a-cookie", "a".repeat(500)]) expect(voterFromCookie(junk, SECRET)).toBeNull();
  });

  it("fails closed without the server secret", () => {
    expect(newVoter("")).toBeNull();
    expect(voterCookieValue("11111111-1111-4111-8111-111111111111", undefined)).toBeNull();
    expect(voterFromCookie("11111111-1111-4111-8111-111111111111.sig", "")).toBeNull();
    expect(designVoteLimitHash("ip", "203.0.113.9", "")).toBeNull();
  });

  it("the rate limiter is given a keyed hash, never the address", () => {
    const hash = designVoteLimitHash("ip", "203.0.113.9", SECRET);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain("203.0.113.9");
    expect(designVoteLimitHash("ip", "203.0.113.9", SECRET)).toBe(hash);
    expect(designVoteLimitHash("ip", "203.0.113.10", SECRET)).not.toBe(hash);
  });
});

describe("design vote: the prize draw form", () => {
  it("accepts an email with the box ticked, trims it and keeps a lower-case copy", () => {
    expect(readEntryForm({ email: "  Pat.Voter+draw@Example.COM ", agree: true, website: "" })).toEqual({ ok: true, email: "Pat.Voter+draw@Example.COM", emailLower: "pat.voter+draw@example.com" });
    expect(readEntryForm({ email: "a@b.co", agree: true })).toMatchObject({ ok: true, emailLower: "a@b.co" });
  });

  it("refuses a missing or badly formed email", () => {
    for (const email of [undefined, null, 5, "", "   ", "nobody", "a@b", "@example.com", "a@@example.com", "a b@example.com", "a@exa mple.com", "a@example..com", "<a@example.com>", "a@example.com,b@example.com", `${"a".repeat(250)}@example.com`])
      expect(readEntryForm({ email, agree: true })).toMatchObject({ ok: false });
    for (const body of [null, "a@example.com", []]) expect(readEntryForm(body)).toMatchObject({ ok: false });
  });

  it("refuses an entry without the rules box ticked (true only, not 'true' or 1)", () => {
    for (const agree of [undefined, false, "true", 1, "on"]) expect(readEntryForm({ email: "a@example.com", agree })).toEqual({ ok: false, error: "Please tick the box to agree to the giveaway rules." });
  });

  it("the hidden field is a trap: anything in it, and the entry is quietly dropped", () => {
    expect(readEntryForm({ email: "a@example.com", agree: true, website: "https://spam.example" })).toEqual({ ok: true, trap: true });
    // Even with a bad email or no tick: a script learns nothing from the answer.
    expect(readEntryForm({ email: "junk", agree: false, website: "x" })).toEqual({ ok: true, trap: true });
    expect(readEntryForm({ email: "a@example.com", agree: true, website: "   " })).toMatchObject({ ok: true, email: "a@example.com" });
  });

  it("no message has an em dash, and the thank-you is neutral", () => {
    expect(DRAW_ENTERED_MESSAGE).toBe("You are in the draw.");
    for (const body of [{}, { email: "x" }, { email: "a@example.com" }]) expect(JSON.stringify(readEntryForm(body))).not.toMatch(/\u2014|\u2013/);
  });
});

describe("design vote: drawing the winners", () => {
  const entries: DrawEntry[] = ["d", "b", "a", "c", "e"].map((voter) => ({ voter, email: `${voter}@example.test` }));
  const finished = new Set(["a", "b", "c"]);

  it("only entries whose voter finished every screen can win", () => {
    expect(eligibleEntries(entries, finished).map((entry) => entry.voter)).toEqual(["a", "b", "c"]);
    expect(eligibleEntries(entries, new Set())).toEqual([]);
    // A voter who finished but did not enter is not in the draw either.
    expect(eligibleEntries(entries, new Set(["a", "zz"])).map((entry) => entry.voter)).toEqual(["a"]);
  });

  it("draws two different winners with the random source it is given", () => {
    const eligible = eligibleEntries(entries, finished);
    const calls: number[] = [];
    const winners = drawWinners(eligible, (max) => (calls.push(max), max - 1));
    expect(calls).toEqual([3, 2]);
    expect(winners?.map((winner) => winner.voter)).toEqual(["c", "b"]);
    expect(drawWinners(eligible, () => 0)?.map((winner) => winner.voter)).toEqual(["a", "b"]);
  });

  it("with the real random source: always two different eligible entries, and everyone gets a turn", () => {
    const eligible = eligibleEntries(entries, finished);
    const seen = new Set<string>();
    for (let i = 0; i < 300; i++) {
      const winners = drawWinners(eligible) as [DrawEntry, DrawEntry];
      expect(winners[0].voter).not.toBe(winners[1].voter);
      for (const winner of winners) {
        expect(finished.has(winner.voter)).toBe(true);
        seen.add(winner.voter);
      }
    }
    expect([...seen].sort()).toEqual(["a", "b", "c"]);
  });

  it("does not draw with fewer than two eligible entries", () => {
    expect(drawWinners([])).toBeNull();
    expect(drawWinners(entries.slice(0, 1))).toBeNull();
  });

  it("does not change the list it was given", () => {
    const eligible = eligibleEntries(entries, finished);
    const before = JSON.stringify(eligible);
    drawWinners(eligible);
    expect(JSON.stringify(eligible)).toBe(before);
  });
});
