import { describe, expect, it } from "vitest";
import { buildBallot, checkPick, designVoteContentProblems, deviceClass, publicState, readDecisionMs, runnersUp, type DesignVoteContent, type VoterPick } from "../designVote/ballot";
import { replayBracket } from "../designVote/bracket";

// Made-up content with style names that could not be anything else, so a leak is easy to spot.
const STYLES = ["STYLE-ALPHA-SECRET", "STYLE-BRAVO-SECRET", "STYLE-CHARLIE-SECRET"];
const content: DesignVoteContent = {
  screens: [{ id: "room", label: "The room", width: 800, height: 500 }, { id: "inbox", label: "The inbox", width: 800, height: 500 }, { id: "phone", label: "On a phone", width: 800, height: 500 }],
  entries: ["room", "inbox", "phone"].flatMap((screen, s) => STYLES.map((style, i) => ({ id: `x${s}${i}q`, screen, style, image: `/design-vote/x${s}${i}q.jpg` }))),
};
const VOTER = "11111111-1111-4111-8111-111111111111";
const flags = { reveal: false, rulesFinal: true };
const nobody: { admin: boolean; entered: boolean; commented?: boolean; offerUrl?: string | null } = { admin: false, entered: false };
const state = (picks: VoterPick[], f = flags, viewer = nobody) => publicState(buildBallot(content, VOTER, picks), f, viewer, "Prize line");

/** Votes like a person: answers whatever pair is shown, `count` times. */
function vote(count: number, choose: (left: string, right: string) => string | null = (left) => left, from: VoterPick[] = []): VoterPick[] {
  const picks = [...from];
  for (let i = 0; i < count; i++) {
    const turn = state(picks).turn;
    if (!turn) break;
    picks.push({ screen: turn.screenId, a: turn.left.id, b: turn.right.id, winner: choose(turn.left.id, turn.right.id) });
  }
  return picks;
}

describe("design vote ballot: what the voting page is sent", () => {
  it("starts at screen 1, pick 1, and counts picks per screen", () => {
    expect(state([])).toMatchObject({ screens: 3, completed: 0, done: false, turn: { screenId: "room", screenLabel: "The room", screenNumber: 1, pick: 1, picks: 2 } });
    expect(state(vote(1)).turn).toMatchObject({ screenNumber: 1, pick: 2, picks: 2 });
    expect(state(vote(2))).toMatchObject({ completed: 1, turn: { screenId: "inbox", screenNumber: 2, pick: 1, picks: 2 } });
  });

  it("is done after the last screen, with the voter's own favourite for each", () => {
    const picks = vote(99);
    expect(picks.length).toBe(6);
    const done = state(picks);
    expect(done).toMatchObject({ done: true, completed: 3, turn: null });
    expect(done.finale?.map((screen) => screen.label)).toEqual(["The room", "The inbox", "On a phone"]);
    expect(done.finale?.map((screen) => screen.favourite?.id)).toEqual([picks[1].winner, picks[3].winner, picks[5].winner]);
  });

  it("the finished page has the runners-up and every design, marked, for each screen", () => {
    const picks = vote(99);
    const finale = state(picks).finale ?? [];
    finale.forEach((screen, index) => {
      const [first, last] = [picks[index * 2], picks[index * 2 + 1]];
      const lost = (pick: VoterPick) => (pick.winner === pick.a ? pick.b : pick.a);
      // The final's loser first, then the design knocked out in the round before.
      expect(screen.runnersUp.map((entry) => entry.id)).toEqual([lost(last), lost(first)]);
      expect(screen.all.map((entry) => entry.id).sort()).toEqual(content.entries.filter((entry) => entry.screen === screen.id).map((entry) => entry.id).sort());
      expect(screen.all.find((entry) => entry.mark === "favourite")?.id).toBe(last.winner);
      expect(screen.all.filter((entry) => entry.mark === "runner-up").length).toBe(2);
    });
  });

  it("runners-up are the final's loser and the semi-finals' losers, and nobody from earlier rounds", () => {
    const eight = Array.from({ length: 8 }, (_, i) => `d${i}`);
    const saved: Array<{ a: string; b: string; winner: string | null }> = [];
    for (let bracket = replayBracket(eight, saved, "v:s"); bracket.next; bracket = replayBracket(eight, saved, "v:s")) saved.push({ a: bracket.next[0], b: bracket.next[1], winner: bracket.next[0] });
    const bracket = replayBracket(eight, saved, "v:s");
    const loser = (index: number) => (saved[index].winner === saved[index].a ? saved[index].b : saved[index].a);
    expect(runnersUp(bracket)).toEqual([loser(6), loser(4), loser(5)]);
    expect(runnersUp(replayBracket(eight, saved.slice(0, 6), "v:s"))).toEqual([]);
    // A skipped final: no favourite, and both finalists are runners-up.
    const skipped = replayBracket(eight, [...saved.slice(0, 6), { ...saved[6], winner: null }], "v:s");
    expect(skipped.champion).toBeNull();
    expect(runnersUp(skipped).slice(0, 2).sort()).toEqual([saved[6].a, saved[6].b].sort());
    expect(runnersUp(skipped).length).toBe(4);
  });

  it("resumes from saved picks at any point, in any order", () => {
    const full = vote(99);
    for (let stop = 0; stop < full.length; stop++) {
      const turn = state([...full.slice(0, stop)].reverse()).turn;
      expect([turn?.left.id, turn?.right.id]).toEqual([full[stop].a, full[stop].b]);
    }
  });

  it("is blind: no style name in anything sent, from the first pick to the thank-you", () => {
    const full = vote(99);
    for (let stop = 0; stop <= full.length; stop++) {
      const sent = JSON.stringify(state(full.slice(0, stop)));
      for (const style of STYLES) expect(sent).not.toContain(style);
      expect(sent.toLowerCase()).not.toContain("style");
    }
    // A design is an id and a picture, nothing more.
    expect(Object.keys(state([]).turn?.left ?? {}).sort()).toEqual(["id", "image"]);
    const finale = state(full).finale ?? [];
    expect(Object.keys(finale[0].favourite ?? {}).sort()).toEqual(["id", "image"]);
    expect(Object.keys(finale[0].runnersUp[0]).sort()).toEqual(["id", "image"]);
    expect(Object.keys(finale[0].all[0]).sort()).toEqual(["id", "image", "mark"]);
  });

  it("a voter who has not finished every screen gets no finished page at all, one pick short included", () => {
    const full = vote(99);
    for (let stop = 0; stop < full.length; stop++) {
      const sent = state(full.slice(0, stop), { reveal: true, rulesFinal: true }, { admin: true, entered: true, commented: true, offerUrl: "/webinar" });
      expect(sent.finale).toBeNull();
      expect(sent.offer).toBeNull();
      for (const style of STYLES) expect(JSON.stringify(sent)).not.toContain(style);
    }
  });

  it("the offer card is only on the finished page, and only when the viewer is given one", () => {
    const full = vote(99);
    expect(state(full).offer).toBeNull();
    expect(state(full, flags, { admin: false, entered: false, offerUrl: null }).offer).toBeNull();
    expect(state(full, flags, { admin: false, entered: false, offerUrl: "/webinar" }).offer).toEqual({ href: "/webinar" });
    expect(state(full.slice(0, 5), flags, { admin: false, entered: false, offerUrl: "/webinar" }).offer).toBeNull();
  });

  it("a finished ballot of nothing but skips unlocks nothing: no names, no finished page, no draw form, no offer", () => {
    const skipped = vote(99, () => null);
    expect(skipped.length).toBe(6);
    const sent = state(skipped, { reveal: true, rulesFinal: true }, { admin: false, entered: false, offerUrl: "/webinar" });
    expect(sent).toMatchObject({ done: true, skippedAll: true, finale: null, offer: null, turn: null, draw: { offered: false } });
    for (const style of STYLES) expect(JSON.stringify(sent)).not.toContain(style);
    expect(buildBallot(content, VOTER, skipped)).toMatchObject({ done: true, chose: false, complete: false });
    // One real choice anywhere makes it a real ballot.
    const one = vote(99, () => null, vote(1));
    expect(buildBallot(content, VOTER, one)).toMatchObject({ done: true, chose: true, complete: true });
    expect(state(one, { reveal: true, rulesFinal: true }, { admin: false, entered: false, offerUrl: "/webinar" })).toMatchObject({ skippedAll: false, offer: { href: "/webinar" }, draw: { offered: true } });
    expect(state(one).finale?.length).toBe(3);
    // Part-way, skipping is just skipping: the draw form is still offered after a screen.
    expect(state(vote(2, () => null))).toMatchObject({ done: false, skippedAll: false, draw: { offered: true } });
  });

  it("says whether the voter has answered the question", () => {
    expect(state(vote(99)).commented).toBe(false);
    expect(state(vote(99), flags, { admin: false, entered: false, commented: true }).commented).toBe(true);
  });

  it("names the style of the voter's own favourites only when the reveal switch is on, and never mid-vote", () => {
    const full = vote(99, (left, right) => (left < right ? left : right));
    const revealed = state(full, { reveal: true, rulesFinal: true });
    const styleOf = (id?: string) => content.entries.find((entry) => entry.id === id)?.style;
    for (const screen of revealed.finale ?? []) {
      expect(screen.favourite?.style).toBe(styleOf(screen.favourite?.id));
      for (const entry of [...screen.runnersUp, ...screen.all]) expect(entry.style).toBe(styleOf(entry.id));
      expect(new Set(screen.all.map((entry) => entry.style)).size).toBe(3);
    }
    const midway = JSON.stringify(state([], { reveal: true, rulesFinal: true }));
    for (const style of STYLES) expect(midway).not.toContain(style);
  });

  it("a screen whose last pair was skipped has no favourite", () => {
    const picks = vote(1, () => null, vote(1));
    expect(state(picks).finale).toBeNull();
    const done = state(vote(99, (left) => left, picks)).finale ?? [];
    expect(done[0].favourite).toBeNull();
    expect(done[0].all.some((entry) => entry.mark === "favourite")).toBe(false);
    expect(done[0].runnersUp.map((entry) => entry.id).sort()).toEqual(content.entries.filter((entry) => entry.screen === "room").map((entry) => entry.id).sort());
    expect(done[1].favourite).not.toBeNull();
  });

  it("offers the prize draw only after a whole screen, and only with final rules (admins excepted)", () => {
    expect(state(vote(1)).draw).toEqual({ offered: false, entered: false, prizeLine: "Prize line" });
    expect(state(vote(2)).draw.offered).toBe(true);
    expect(state(vote(99)).draw.offered).toBe(true);
    const draft = { reveal: false, rulesFinal: false };
    expect(state(vote(99), draft).draw.offered).toBe(false);
    expect(state(vote(99), draft, { admin: true, entered: false }).draw.offered).toBe(true);
    expect(state(vote(1), draft, { admin: true, entered: false }).draw.offered).toBe(false);
    expect(state(vote(2), flags, { admin: false, entered: true }).draw.entered).toBe(true);
  });

  it("adding a screen or a design later needs no code: the ballot simply grows", () => {
    const grown: DesignVoteContent = { screens: [...content.screens, { id: "extra", label: "Extra", width: 800, height: 500 }], entries: [...content.entries, { id: "n1", screen: "extra", style: "S1", image: "/design-vote/n1.jpg" }, { id: "n2", screen: "extra", style: "S2", image: "/design-vote/n2.jpg" }, { id: "n3", screen: "room", style: "S3", image: "/design-vote/n3.jpg" }] };
    const full = vote(99);
    const ballot = buildBallot(grown, VOTER, full);
    expect(ballot.screens.length).toBe(4);
    expect(ballot.done).toBe(false);
    // And removing one leaves its picks out without breaking anything.
    const shrunk: DesignVoteContent = { screens: content.screens.slice(1), entries: content.entries.filter((entry) => entry.screen !== "room") };
    expect(buildBallot(shrunk, VOTER, full)).toMatchObject({ done: true, completed: 2 });
  });

  it("a screen with fewer than two designs is left out of the vote", () => {
    const thin: DesignVoteContent = { screens: [...content.screens, { id: "thin", label: "Thin", width: 800, height: 500 }], entries: [...content.entries, { id: "t1", screen: "thin", style: "S", image: "/design-vote/t1.jpg" }] };
    expect(buildBallot(thin, VOTER, []).screens.map((item) => item.screen.id)).toEqual(["room", "inbox", "phone"]);
  });

  it("with nothing to vote on, nobody is 'done'", () => {
    expect(buildBallot({ screens: [], entries: [] }, VOTER, [])).toMatchObject({ done: false, completed: 0, current: -1 });
  });
});

describe("design vote: the server's check on a pick", () => {
  const ballot = (picks: VoterPick[] = []) => buildBallot(content, VOTER, picks);
  const next = (picks: VoterPick[] = []) => state(picks).turn as NonNullable<ReturnType<typeof state>["turn"]>;
  const check = (body: unknown, picks: VoterPick[] = []) => checkPick(content, ballot(picks), body);

  it("accepts the pair that is next, either way round, with either winner or a skip", () => {
    const turn = next();
    const [a, b] = [turn.left.id, turn.right.id];
    expect(check({ screen: "room", a, b, winner: a })).toEqual({ ok: true, pick: { screen: "room", a, b, winner: a }, measure: { decisionMs: null, winnerSide: "left", device: null } });
    expect(check({ screen: "room", a: b, b: a, winner: a }).ok).toBe(true);
    expect(check({ screen: "room", a, b, winner: b }).ok).toBe(true);
    expect(check({ screen: "room", a, b, winner: null }).ok).toBe(true);
  });

  it("works out the winner's side itself, whatever the browser says, and keeps the measurements within limits", () => {
    const turn = next();
    const [left, right] = [turn.left.id, turn.right.id];
    const measure = (body: Record<string, unknown>) => {
      const checked = check({ screen: "room", a: left, b: right, ...body });
      return checked.ok ? checked.measure : null;
    };
    expect(measure({ winner: left, decisionMs: 1234.4, width: 390 })).toEqual({ decisionMs: 1234, winnerSide: "left", device: "phone" });
    expect(measure({ winner: right, decisionMs: 0, width: 800 })).toEqual({ decisionMs: 0, winnerSide: "right", device: "tablet" });
    // The pair sent the other way round, and a made-up side: the bracket's left is still left.
    const swapped = check({ screen: "room", a: right, b: left, winner: left, winnerSide: "right", side: "right", width: 1440 });
    expect(swapped.ok && swapped.measure).toEqual({ decisionMs: null, winnerSide: "left", device: "desktop" });
    expect(measure({ winner: null, decisionMs: 900, width: 1440 })).toEqual({ decisionMs: 900, winnerSide: null, device: "desktop" });
    expect(measure({ winner: left, decisionMs: -5 })?.decisionMs).toBe(0);
    expect(measure({ winner: left, decisionMs: 9_999_999 })?.decisionMs).toBe(600_000);
    for (const junk of ["1200", null, NaN, Infinity, {}, [], true]) expect(measure({ winner: left, decisionMs: junk, width: junk })).toEqual({ decisionMs: null, winnerSide: "left", device: null });
  });

  it("clamps the time taken to 0 to 600000 ms and sorts a width into phone, tablet or desktop", () => {
    expect([readDecisionMs(-1), readDecisionMs(0), readDecisionMs(599_999.6), readDecisionMs(600_001), readDecisionMs(undefined), readDecisionMs("5")]).toEqual([0, 0, 600_000, 600_000, null, null]);
    expect([deviceClass(320), deviceClass(639), deviceClass(640), deviceClass(1023), deviceClass(1024), deviceClass(3840)]).toEqual(["phone", "phone", "tablet", "tablet", "desktop", "desktop"]);
    expect([deviceClass(0), deviceClass(-10), deviceClass(50_000), deviceClass("390"), deviceClass(null)]).toEqual([null, null, null, null, null]);
  });

  it("refuses a body that is not a pick", () => {
    for (const body of [null, "x", [], {}, { screen: "room" }, { screen: "room", a: 1, b: 2, winner: null }, { screen: "room", a: "x00q", b: "x01q" }, { screen: "room", a: "x00q", b: "x01q", winner: 5 }])
      expect(check(body)).toEqual({ ok: false, status: 400, error: "bad_request" });
  });

  it("refuses a screen or a design that does not exist", () => {
    expect(check({ screen: "nope", a: "x00q", b: "x01q", winner: null })).toMatchObject({ ok: false, status: 400, error: "unknown_screen" });
    expect(check({ screen: "room", a: "x00q", b: "made-up", winner: null })).toMatchObject({ ok: false, status: 400, error: "unknown_entry" });
    expect(check({ screen: "room", a: "made-up", b: "x00q", winner: null })).toMatchObject({ ok: false, status: 400, error: "unknown_entry" });
  });

  it("refuses designs from another screen", () => {
    expect(check({ screen: "room", a: "x00q", b: "x10q", winner: "x00q" })).toMatchObject({ ok: false, status: 400, error: "wrong_screen" });
    expect(check({ screen: "inbox", a: "x00q", b: "x01q", winner: "x00q" })).toMatchObject({ ok: false, status: 400, error: "wrong_screen" });
  });

  it("refuses a design against itself, and a winner that is neither design", () => {
    expect(check({ screen: "room", a: "x00q", b: "x00q", winner: "x00q" })).toMatchObject({ ok: false, status: 400, error: "same_entry" });
    const turn = next();
    const other = content.entries.find((entry) => entry.screen === "room" && entry.id !== turn.left.id && entry.id !== turn.right.id)?.id;
    expect(check({ screen: "room", a: turn.left.id, b: turn.right.id, winner: other })).toMatchObject({ ok: false, status: 400, error: "bad_winner" });
    expect(check({ screen: "room", a: turn.left.id, b: turn.right.id, winner: "x10q" })).toMatchObject({ ok: false, status: 400, error: "bad_winner" });
  });

  it("refuses a real pair that is not the one shown next (out of order, forged, or from a later screen)", () => {
    const turn = next();
    const third = content.entries.find((entry) => entry.screen === "room" && entry.id !== turn.left.id && entry.id !== turn.right.id)?.id as string;
    expect(check({ screen: "room", a: turn.left.id, b: third, winner: third })).toEqual({ ok: false, status: 409, error: "not_next" });
    expect(check({ screen: "inbox", a: "x10q", b: "x11q", winner: "x10q" })).toEqual({ ok: false, status: 409, error: "not_next" });
    expect(check({ screen: "phone", a: "x20q", b: "x21q", winner: "x20q" })).toEqual({ ok: false, status: 409, error: "not_next" });
  });

  it("refuses the same pair a second time, and anything once the vote is finished", () => {
    const turn = next();
    const first = { screen: "room", a: turn.left.id, b: turn.right.id, winner: turn.left.id };
    expect(check(first, [first])).toEqual({ ok: false, status: 409, error: "not_next" });
    expect(check(first, vote(99))).toEqual({ ok: false, status: 409, error: "finished" });
  });

  it("so a voter can never save more than n - 1 picks a screen, whatever a script sends", () => {
    // Every possible pick body for every screen, sent over and over: only the shown pair ever gets in.
    const picks: VoterPick[] = [];
    for (let round = 0; round < 12; round++)
      for (const a of content.entries)
        for (const b of content.entries) {
          const checked = checkPick(content, buildBallot(content, VOTER, picks), { screen: a.screen, a: a.id, b: b.id, winner: a.id });
          if (checked.ok) picks.push(checked.pick);
        }
    expect(picks.length).toBe(6);
    expect(buildBallot(content, VOTER, picks).done).toBe(true);
  });
});

describe("design vote: the content file's own check", () => {
  it("passes good content", () => expect(designVoteContentProblems(content)).toEqual([]));

  it("names each kind of mistake", () => {
    const problems = (change: Partial<DesignVoteContent>) => designVoteContentProblems({ ...content, ...change }).join(" | ");
    expect(problems({ screens: [...content.screens, { id: "room", label: "Again", width: 800, height: 500 }] })).toContain('"room" is used twice');
    expect(problems({ screens: [...content.screens, { id: "Bad Id", label: "x", width: 800, height: 500 }] })).toContain("lower-case letters");
    expect(problems({ screens: [...content.screens, { id: "lonely", label: "Lonely", width: 800, height: 500 }] })).toContain("needs at least two entries");
    expect(problems({ entries: [...content.entries, { ...content.entries[0] }] })).toContain("is used twice");
    expect(problems({ entries: [...content.entries, { id: "zz1", screen: "nowhere", style: "S", image: "/design-vote/zz1.jpg" }] })).toContain("not listed");
    expect(problems({ entries: [...content.entries, { id: "zz1", screen: "room", style: "S", image: "/elsewhere/zz1.jpg" }] })).toContain("under /design-vote/");
    expect(problems({ entries: [...content.entries, { id: "zz1", screen: "room", style: "S", image: content.entries[0].image }] })).toContain("used by two entries");
    expect(problems({ entries: [...content.entries, { id: "zz1", screen: "room", style: " ", image: "/design-vote/zz1.jpg" }] })).toContain("has no style");
    expect(problems({ entries: [...content.entries, { id: "zz1", screen: "room", style: STYLES[0], image: "/design-vote/zz1.jpg" }] })).toContain("two entries with the style");
  });

  it("refuses an id or a picture name that gives the style away", () => {
    const telling = (id: string, image: string) => designVoteContentProblems({ ...content, entries: [...content.entries, { id, screen: "room", style: "Oak Birch", image }] }).join(" | ");
    expect(telling("room-birch", "/design-vote/zz1.jpg")).toContain('contains "birch"');
    expect(telling("zz1", "/design-vote/oak-room.jpg")).toContain('contains "oak"');
    expect(telling("zz1", "/design-vote/zz1.jpg")).toBe("");
  });
});
