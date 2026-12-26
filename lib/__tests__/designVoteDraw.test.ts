import { describe, expect, it } from "vitest";
import { DRAW_ENTERED_MESSAGE, EMAIL_PLAIN_MESSAGE, drawWinners, eligibleEntries, readEntryForm, uniqueEntries, type DrawEntry, COMMENT_MAX, readCommentForm } from "../designVote/draw";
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

  it("accepts plain ASCII addresses only, and says so in plain words", () => {
    for (const email of ["jos\u00e9@example.com", "pat@ex\u00e4mple.com", "\u0399van@example.com", "pat@example.c\u043em", "\u30e6\u30fc\u30b6\u30fc@example.com", "KELV\u0130N@example.com", "pat\u200b@example.com"])
      expect(readEntryForm({ email, agree: true })).toEqual({ ok: false, error: EMAIL_PLAIN_MESSAGE });
    expect(EMAIL_PLAIN_MESSAGE).toBe("Please use an email address with plain letters and numbers only (no accents or special characters).");
    // Control characters are not an address either.
    expect(readEntryForm({ email: "pat\u0001@example.com", agree: true })).toMatchObject({ ok: false });
    // So the lower-case copy is always exactly what the database's lower() gives: ASCII letters only change.
    const form = readEntryForm({ email: "PAT.O'Neil+Draw_1@EXAMPLE.Co.UK", agree: true });
    expect(form).toEqual({ ok: true, email: "PAT.O'Neil+Draw_1@EXAMPLE.Co.UK", emailLower: "pat.o'neil+draw_1@example.co.uk" });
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
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 26, 12, minute)).toISOString();
  const entry = (voter: string, email: string, minute: number): DrawEntry => ({ voter, email, emailLower: email.toLowerCase(), at: at(minute) });
  const entries: DrawEntry[] = ["d", "b", "a", "c", "e"].map((voter, i) => entry(voter, `${voter}@example.test`, i));
  const finished = new Set(["a", "b", "c"]);

  it("only entries whose voter finished every screen can win", () => {
    expect(eligibleEntries(entries, finished).map((item) => item.voter).sort()).toEqual(["a", "b", "c"]);
    expect(eligibleEntries(entries, new Set())).toEqual([]);
    // A voter who finished but did not enter is not in the draw either.
    expect(eligibleEntries(entries, new Set(["a", "zz"])).map((item) => item.voter)).toEqual(["a"]);
  });

  it("an email address entered by several voters counts once: the earliest entry", () => {
    const repeated = [entry("v3", "PAT@example.test", 30), entry("v1", "pat@example.test", 10), entry("v2", "Pat@Example.test", 20), entry("v4", "sam@example.test", 5)];
    expect(uniqueEntries(repeated).map((item) => item.voter)).toEqual(["v4", "v1"]);
    expect(uniqueEntries(repeated).map((item) => item.email)).toEqual(["sam@example.test", "pat@example.test"]);
    expect(eligibleEntries(repeated, new Set(["v1", "v2", "v3", "v4"])).map((item) => item.voter)).toEqual(["v4", "v1"]);
    // Entering an address many times buys no extra chances: three entries, one place in the draw.
    expect(drawWinners(eligibleEntries(repeated, new Set(["v1", "v2", "v3"])))).toBeNull();
  });

  it("the earliest entry that did not finish does not shut out the same address from a voter who did", () => {
    const repeated = [entry("early", "pat@example.test", 1), entry("later", "pat@example.test", 2), entry("other", "sam@example.test", 3)];
    expect(eligibleEntries(repeated, new Set(["later", "other"])).map((item) => item.voter)).toEqual(["later", "other"]);
  });

  it("two entries made at the same moment are put in a fixed order", () => {
    const same = [entry("b", "x@example.test", 1), entry("a", "X@example.test", 1)];
    expect(uniqueEntries(same).map((item) => item.voter)).toEqual(["a"]);
    expect(uniqueEntries([...same].reverse()).map((item) => item.voter)).toEqual(["a"]);
  });

  it("draws two different winners with the random source it is given", () => {
    const eligible = eligibleEntries(entries, finished);
    const calls: number[] = [];
    const winners = drawWinners(eligible, (max) => (calls.push(max), max - 1));
    expect(calls).toEqual([3, 2]);
    // Eligible entries are in the order they were made: b, a, c.
    expect(eligible.map((item) => item.voter)).toEqual(["b", "a", "c"]);
    expect(winners?.map((winner) => winner.voter)).toEqual(["c", "a"]);
    expect(drawWinners(eligible, () => 0)?.map((winner) => winner.voter)).toEqual(["b", "a"]);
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

describe("design vote: the one question's form", () => {
  it("takes plain text of 1 to 500 characters, trimmed", () => {
    expect(readCommentForm({ text: "  I liked the calm ones.  " })).toEqual({ ok: true, text: "I liked the calm ones." });
    expect(readCommentForm({ text: "x".repeat(COMMENT_MAX) })).toEqual({ ok: true, text: "x".repeat(500) });
    expect(readCommentForm({ text: "x".repeat(COMMENT_MAX + 1) })).toEqual({ ok: false, error: "Please keep it to 500 characters or fewer." });
    // Counted as characters a person sees, not bytes: 500 accented letters fit.
    expect(readCommentForm({ text: "\u00e9".repeat(500) }).ok).toBe(true);
  });

  it("refuses nothing, blanks, and anything that is not text", () => {
    for (const body of [null, undefined, "text", [], {}, { text: "" }, { text: "  \n " }, { text: 5 }, { text: ["a"] }, { text: "\u0000\u0001" }]) expect(readCommentForm(body)).toEqual({ ok: false, error: "Please write a few words first." });
  });

  it("drops control characters, keeps line breaks, and leaves markup as plain characters", () => {
    expect(readCommentForm({ text: "one\r\ntwo\rthree\u0000\u0007\u001b\u007f" })).toEqual({ ok: true, text: "one\ntwo\nthree" });
    expect(readCommentForm({ text: "<b>bold</b> & <script>x</script>" })).toEqual({ ok: true, text: "<b>bold</b> & <script>x</script>" });
  });

  it("a filled-in trap field is a script: thanked and dropped", () => {
    expect(readCommentForm({ text: "Buy now", website: "https://spam.example" })).toEqual({ ok: true, trap: true });
    expect(readCommentForm({ text: "Fine", website: "  " })).toEqual({ ok: true, text: "Fine" });
  });
});
