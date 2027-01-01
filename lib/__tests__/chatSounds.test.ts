import { expect, it } from "vitest";
import { playChatSound, type ChatSound } from "../chatSounds";
import { NotificationSoundTracker } from "../notificationSound";

function fakeAudio(state = "running") {
  const notes: { hz: number; start: number; stop: number; onended(): void }[] = [];
  const envelopes: [number, number][][] = [];
  const connected = new Set<object>();
  const node = {
    connect() { connected.add(this); },
    disconnect() { connected.delete(this); },
  };
  const audio = {
    currentTime: 10, state,
    createOscillator() {
      const event = { hz: 0, start: 0, stop: 0, onended() {} };
      const tone = {
        ...node,
        frequency: { setValueAtTime(hz: number) { event.hz = hz; } },
        onended() {},
        start(time: number) { event.start = time; },
        stop(time: number) { event.stop = time; event.onended = tone.onended; },
      };
      notes.push(event);
      return tone;
    },
    createGain() {
      const points: [number, number][] = [];
      envelopes.push(points);
      const point = (value: number, time: number) => points.push([value, time]);
      return { ...node, gain: { setValueAtTime: point, linearRampToValueAtTime: point, exponentialRampToValueAtTime: point } };
    },
  } as unknown as AudioContext;
  return { audio, notes, envelopes, connected };
}

const sounds: Record<ChatSound, number[]> = {
  chime: [660, 880], pulse: [440, 440 * 4 / 3], mentions: [880, 660], replies: [880, 660],
  requests: [740], assistant: [523, 659], status: [698, 523], room: [784, 1176],
  price: [659, 831, 988, 659, 831, 988], scanner: [988, 988], live: [392, 588, 784],
};
for (const kind of Object.keys(sounds) as ChatSound[]) {
  it(`plays and releases ${kind}`, () => {
    const { audio, notes, envelopes, connected } = fakeAudio();
    expect(playChatSound(audio, kind)).toBe(true);
    expect(notes.length).toBe(sounds[kind].length * 3);
    expect(notes.filter((_, i) => i % 3 === 0).map(n => n.hz)).toEqual(sounds[kind]);
    expect(connected.size).toBe(notes.length * 2);
    notes.forEach(({ start, stop, onended }, i) => {
      expect(start).toBeGreaterThanOrEqual(audio.currentTime);
      expect(stop - audio.currentTime).toBeLessThan(kind === "price" ? 1.5 : .9);
      const [first, peak, tail, last] = envelopes[i];
      expect(first).toEqual([0, start]);
      expect(peak[1]).toBeGreaterThan(start);
      expect(tail[1]).toBeGreaterThan(peak[1]);
      expect(tail[0]).toBeGreaterThan(0);
      expect(tail[0]).toBeLessThan(peak[0]);
      expect(last).toEqual([0, stop]);
      expect(stop).toBeGreaterThan(tail[1]);
      onended();
    });
    expect(connected.size).toBe(0);
    // Sum all overlapping envelopes, even if every wave peaks in phase.
    const peaks = envelopes.map(([, [, time]]) => envelopes.reduce((sum, [[, a], [level, b], [tail, c], [, d]]) => {
      if (time < a || time >= d) return sum;
      if (time < b) return sum + level * (time - a) / (b - a);
      if (time < c) return sum + level * (tail / level) ** ((time - b) / (c - b));
      return sum + tail * (d - time) / (d - c);
    }, 0));
    expect(Math.max(...peaks)).toBeGreaterThan(.06);
    expect(Math.max(...peaks)).toBeLessThan(.13);
  });
}

it("creates no nodes when off or locked", () => {
  for (const state of ["running", "suspended", "closed"]) {
    const { audio, notes, envelopes } = fakeAudio(state);
    expect(playChatSound(audio, state === "running" ? null : "price")).toBe(false);
    expect([notes, envelopes]).toEqual([[], []]);
  }
});

it("selects only the newest fresh unread item, even in a mixed batch", () => {
  const tracker = new NotificationSoundTracker();
  const item = { id: "a", created_at: "1", category: "requests", read_at: null };
  tracker.observe([item]);
  const reply = { ...item, id: "b", category: "replies", created_at: "2" };
  const batch = [item, { ...item, id: "c", created_at: "3", read_at: "4" }, reply];
  expect(tracker.observeFresh(batch)).toBe(reply);
  expect(tracker.observeFresh(batch)).toBeUndefined();
});
