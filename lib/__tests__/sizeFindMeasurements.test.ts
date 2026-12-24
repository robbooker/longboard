import { describe, expect, it } from "vitest";
import { chooseMeasurements } from "../../scripts/size/find-measurements.mjs";

// "Chat size budget": a run started by a label or a description edit compares the sizes another run
// already measured for the commit (scripts/size/find-measurements.mjs) and builds nothing itself.

type Run = { id: number; status: string; created_at: string };
const run = (id: number, status: string, minute: number): Run => ({ id, status, created_at: `2026-12-24T10:${String(minute).padStart(2, "0")}:00Z` });
const files = (...names: string[]) => names.map((name) => ({ name, expired: false }));
const both = files("chat-sizes-branch", "chat-sizes-main");
const SELF = 99;
const self = run(SELF, "in_progress", 30);

describe("the measurements a label or description run compares", () => {
  it("takes the commit's finished run", () => {
    expect(chooseMeasurements([self, run(1, "completed", 1)], new Map([[1, both]]), SELF)).toEqual({ run: 1 });
  });

  it("takes the newest run that has them, whatever order the list comes in", () => {
    const runs = [run(1, "completed", 1), self, run(3, "completed", 9), run(2, "completed", 5)];
    expect(chooseMeasurements(runs, new Map([[1, both], [2, both], [3, []]]), SELF)).toEqual({ run: 2 });
  });

  it("takes a run that is still going once both sides are measured", () => {
    expect(chooseMeasurements([self, run(1, "in_progress", 1)], new Map([[1, both]]), SELF)).toEqual({ run: 1 });
  });

  it("waits for a run that is still measuring, even with one side done", () => {
    for (const status of ["queued", "in_progress", "pending", "waiting", "requested"]) {
      expect(chooseMeasurements([self, run(1, status, 1)], new Map([[1, files("chat-sizes-branch")]]), SELF)).toEqual({ wait: true });
      expect(chooseMeasurements([self, run(1, status, 1)], new Map(), SELF)).toEqual({ wait: true });
    }
  });

  it("takes the branch alone from a finished run (main did not build there)", () => {
    expect(chooseMeasurements([self, run(1, "completed", 1)], new Map([[1, files("chat-sizes-branch")]]), SELF)).toEqual({ run: 1 });
  });

  it("never takes main alone, or files that have expired", () => {
    expect(chooseMeasurements([self, run(1, "completed", 1)], new Map([[1, files("chat-sizes-main")]]), SELF)).toEqual({ missing: true });
    const expired = both.map((a) => ({ ...a, expired: true }));
    expect(chooseMeasurements([self, run(1, "completed", 1)], new Map([[1, expired]]), SELF)).toEqual({ missing: true });
  });

  it("fails when the commit was never measured and no run is left to do it", () => {
    expect(chooseMeasurements([self], new Map(), SELF)).toEqual({ missing: true });
    expect(chooseMeasurements([self, run(1, "completed", 1), run(2, "completed", 2)], new Map([[1, []], [2, files("chat-speed")]]), SELF)).toEqual({ missing: true });
  });

  it("never counts itself, as a source or as a run to wait for", () => {
    expect(chooseMeasurements([self], new Map([[SELF, both]]), SELF)).toEqual({ missing: true });
    expect(chooseMeasurements([self], new Map([[SELF, both]]), String(SELF))).toEqual({ missing: true });
  });

  it("prefers an older finished run to waiting for a newer one", () => {
    expect(chooseMeasurements([self, run(1, "completed", 1), run(2, "queued", 5)], new Map([[1, both]]), SELF)).toEqual({ run: 1 });
  });
});
