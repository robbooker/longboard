import { describe, expect, it } from "vitest";
import {
  TASK_BATCH_MAX,
  TaskInputError,
  addDays,
  centralToday,
  compareTasks,
  currentTaskWeek,
  matchTasksToFinish,
  mondayKey,
  movedTaskOrder,
  reorderedPositions,
  shiftTaskWeek,
  startOfCentralDay,
  taskStillListed,
  taskTitle,
  taskWeekRange,
  tasksInGroup,
  tasksToAdd,
  tasksToCarry,
  tasksToFinish,
  topTaskPosition,
  withoutDuplicateTasks,
  type ChatTask,
} from "@/lib/chatTasks";

const task = (id: string, extra: Partial<ChatTask> = {}): ChatTask => ({ id, title: id, kind: "small", done: false, doneAt: null, week: "2026-12-21", position: 0, ...extra });

describe("the week a task belongs to (Monday, US Central)", () => {
  it.each([
    ["Monday just after midnight Central", "2026-12-21T06:00:01Z", "2026-12-21"],
    ["midweek", "2026-12-24T18:00:00Z", "2026-12-21"],
    ["Sunday belongs to the week that began six days before", "2026-12-27T20:00:00Z", "2026-12-21"],
    ["Sunday 11:59 pm Central, already Monday in UTC", "2026-12-28T05:59:00Z", "2026-12-21"],
    ["Monday 12:00 am Central", "2026-12-28T06:00:00Z", "2026-12-28"],
    ["a week that crosses the new year", "2027-01-02T12:00:00Z", "2026-12-28"],
    ["the Sunday clocks go forward (2 am does not exist)", "2026-03-08T08:30:00Z", "2026-03-02"],
    ["the Monday after clocks go forward (Central is UTC-5)", "2026-03-09T05:00:00Z", "2026-03-09"],
    ["one minute before that Monday", "2026-03-09T04:59:00Z", "2026-03-02"],
    ["the Sunday clocks go back (1 am happens twice)", "2026-11-01T06:30:00Z", "2026-10-26"],
    ["the Monday after clocks go back (Central is UTC-6)", "2026-11-02T06:00:00Z", "2026-11-02"],
    ["one minute before that Monday", "2026-11-02T05:59:00Z", "2026-10-26"],
  ])("%s", (_name, now, monday) => {
    expect(currentTaskWeek(new Date(now))).toBe(monday);
    expect(mondayKey(currentTaskWeek(new Date(now)))).toBe(monday);
  });

  it("today in Central", () => {
    expect(centralToday(new Date("2026-12-25T05:30:00Z"))).toBe("2026-12-24");
    expect(centralToday(new Date("2026-12-25T06:00:00Z"))).toBe("2026-12-25");
  });

  it("moves by whole weeks across daylight-saving changes and years", () => {
    expect(shiftTaskWeek("2026-03-02", 1)).toBe("2026-03-09");
    expect(shiftTaskWeek("2026-11-02", -1)).toBe("2026-10-26");
    expect(shiftTaskWeek("2026-12-28", 1)).toBe("2027-01-04");
    expect(shiftTaskWeek(shiftTaskWeek("2026-12-21", 5), -5)).toBe("2026-12-21");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });

  it("accepts only a real Monday as a week", () => {
    expect(mondayKey("2026-12-21")).toBe("2026-12-21");
    for (const bad of ["2026-12-22", "2026-12-20", "2026-02-30", "2026-13-01", "21-12-2026", "2026-12-21T00:00:00Z", "", null, undefined, 20261221, {}]) expect(mondayKey(bad)).toBeNull();
  });

  it("names the days a week covers, with no dash", () => {
    expect(taskWeekRange("2026-12-21")).toBe("Dec 21 to 27");
    expect(taskWeekRange("2026-12-28")).toBe("Dec 28 to Jan 3");
    expect(taskWeekRange("2026-12-28")).not.toMatch(/[–—]/);
  });

  it("finds the start of the Central day, also on the two clock-change days", () => {
    expect(new Date(startOfCentralDay(Date.parse("2026-12-24T18:30:15.250Z"))).toISOString()).toBe("2026-12-24T06:00:00.000Z");
    expect(new Date(startOfCentralDay(Date.parse("2026-07-04T04:59:59Z"))).toISOString()).toBe("2026-07-03T05:00:00.000Z");
    // The two days the clocks change: midnight is found by the date, not by counting hours back.
    for (const at of ["2026-03-08T07:30:00Z", "2026-03-08T20:00:00Z", "2026-03-09T04:59:59Z"]) expect(new Date(startOfCentralDay(Date.parse(at))).toISOString()).toBe("2026-03-08T06:00:00.000Z");
    for (const at of ["2026-11-01T05:30:00Z", "2026-11-01T20:00:00Z", "2026-11-02T05:59:59Z"]) expect(new Date(startOfCentralDay(Date.parse(at))).toISOString()).toBe("2026-11-01T05:00:00.000Z");
  });
});

describe("titles", () => {
  it("makes one tidy line", () => {
    expect(taskTitle("  Call   the\n bank \t")).toBe("Call the bank");
    expect(taskTitle("x".repeat(300))).toHaveLength(300);
  });
  it("refuses empty, too long and non-text", () => {
    for (const bad of ["", "   ", "\n", "x".repeat(301), 5, null, undefined, {}, ["a"]]) expect(() => taskTitle(bad)).toThrow(TaskInputError);
  });
});

describe("order", () => {
  const list = [
    task("old", { position: 10 }),
    task("new", { position: 30 }),
    task("mid", { position: 20 }),
    task("done-early", { done: true, doneAt: "2026-12-24T15:00:00Z", position: 99 }),
    task("done-late", { done: true, doneAt: "2026-12-24T17:00:00Z", position: 1 }),
    task("project", { kind: "project", position: 50 }),
    task("other-week", { week: "2026-12-14", position: 60 }),
  ];

  it("open tasks newest first, finished ones at the bottom, most recently finished first", () => {
    expect(tasksInGroup(list, "2026-12-21", "small").map((t) => t.id)).toEqual(["new", "mid", "old", "done-late", "done-early"]);
    expect(tasksInGroup(list, "2026-12-21", "project").map((t) => t.id)).toEqual(["project"]);
    expect(tasksInGroup(list, "2026-12-07", "small")).toEqual([]);
  });

  it("is steady when two tasks share a position", () => {
    const pair = [task("b", { position: 5 }), task("a", { position: 5 })];
    expect([...pair].sort(compareTasks).map((t) => t.id)).toEqual(["a", "b"]);
    expect([...pair].reverse().sort(compareTasks).map((t) => t.id)).toEqual(["a", "b"]);
  });

  it("a new task lands on top of everything", () => {
    expect(topTaskPosition([], 1000)).toBe(1000);
    expect(topTaskPosition([task("a", { position: 5000 })], 1000)).toBe(5001);
    expect(topTaskPosition([task("a", { position: 5 })], 1000)).toBe(1000);
  });

  it("reorders the open tasks of a group, keeps finished ones out, and ignores ids that are not in it", () => {
    const group = tasksInGroup(list, "2026-12-21", "small");
    const moves = reorderedPositions(group, ["old", "stranger", "new", "done-late", "old"]);
    const after = group.map((t) => ({ ...t, position: moves.find((m) => m.id === t.id)?.position ?? t.position })).sort(compareTasks);
    // "mid" was left out of the request: it keeps its place after the listed ones.
    expect(after.map((t) => t.id)).toEqual(["old", "new", "mid", "done-late", "done-early"]);
    expect(moves.every((m) => ["old", "new", "mid"].includes(m.id))).toBe(true);
    expect(new Set(after.filter((t) => !t.done).map((t) => t.position)).size).toBe(3);
    // Positions never rise above the group's top, so a later add is still first.
    expect(Math.max(...after.filter((t) => !t.done).map((t) => t.position))).toBe(30);
  });

  it("changes nothing when the order is already that", () => {
    const group = [task("a", { position: 3 }), task("b", { position: 2 }), task("c", { position: 1 })];
    expect(reorderedPositions(group, ["a", "b", "c"])).toEqual([]);
    expect(reorderedPositions([], ["a"])).toEqual([]);
  });

  it("separates tasks that share a position", () => {
    const group = [task("a", { position: 7 }), task("b", { position: 7 }), task("c", { position: 7 })];
    const moves = reorderedPositions(group, ["c", "a", "b"]);
    const after = group.map((t) => ({ ...t, position: moves.find((m) => m.id === t.id)?.position ?? t.position })).sort(compareTasks);
    expect(after.map((t) => t.id)).toEqual(["c", "a", "b"]);
    expect(after.every((t) => t.position > 0)).toBe(true);
  });

  it("moves one place up or down, and not past an end or for a finished task", () => {
    const group = tasksInGroup(list, "2026-12-21", "small");
    expect(movedTaskOrder(group, "mid", -1)).toEqual(["mid", "new", "old"]);
    expect(movedTaskOrder(group, "mid", 1)).toEqual(["new", "old", "mid"]);
    expect(movedTaskOrder(group, "new", -1)).toBeNull();
    expect(movedTaskOrder(group, "old", 1)).toBeNull();
    expect(movedTaskOrder(group, "done-late", -1)).toBeNull();
    expect(movedTaskOrder(group, "nobody", 1)).toBeNull();
  });
});

describe("what still shows, and what carries forward", () => {
  const now = Date.parse("2026-12-24T18:00:00Z");
  it("a finished task shows for the rest of the Central day it was finished on", () => {
    expect(taskStillListed(task("a"), now)).toBe(true);
    expect(taskStillListed(task("a", { done: true, doneAt: "2026-12-24T06:00:00Z" }), now)).toBe(true);
    expect(taskStillListed(task("a", { done: true, doneAt: "2026-12-24T05:59:59Z" }), now)).toBe(false);
    expect(taskStillListed(task("a", { done: true, doneAt: null }), now)).toBe(true);
  });
  it("carries only unfinished tasks from earlier weeks", () => {
    const list = [task("past", { week: "2026-12-14" }), task("older", { week: "2026-11-30" }), task("past-done", { week: "2026-12-14", done: true }), task("now"), task("later", { week: "2026-12-28" })];
    expect(tasksToCarry(list, "2026-12-21").map((t) => t.id)).toEqual(["past", "older"]);
    expect(tasksToCarry(list, "2026-11-30")).toEqual([]);
  });
});

describe("the assistant's add request", () => {
  const now = new Date("2026-12-24T18:00:00Z");
  it("reads titles, kinds and weeks, with this week as the default", () => {
    expect(tasksToAdd({ items: [{ title: " Pay  invoice " }, { title: "Launch", kind: "project", week: "2026-12-28" }, { title: "Odd kind", kind: "huge" }] }, now)).toEqual([
      { title: "Pay invoice", kind: "small", week: "2026-12-21" },
      { title: "Launch", kind: "project", week: "2026-12-28" },
      { title: "Odd kind", kind: "small", week: "2026-12-21" },
    ]);
  });
  it("refuses a missing or empty list, more than 50, a bad title and a week that is not a Monday", () => {
    for (const bad of [null, {}, { items: [] }, { items: "x" }, { items: [{}] }, { items: [null] }, { items: [{ title: "x".repeat(301) }] }, { items: [{ title: "a", week: "2026-12-22" }] }, { items: [{ title: "a", week: null }] }, { items: Array(TASK_BATCH_MAX + 1).fill({ title: "a" }) }])
      expect(() => tasksToAdd(bad, now)).toThrow(TaskInputError);
    expect(tasksToAdd({ items: Array(TASK_BATCH_MAX).fill({ title: "a" }) }, now)).toHaveLength(TASK_BATCH_MAX);
  });
  it("skips a task already on the list in the same week under the same words", () => {
    // The list as the card shows it: open tasks and the ones finished today.
    const listed = [task("1", { title: "Pay invoice" }), task("2", { title: "Done today", done: true, doneAt: now.toISOString() }), task("3", { title: "Next", week: "2026-12-28" })];
    const wanted = tasksToAdd({ items: [{ title: "pay   INVOICE" }, { title: "done TODAY" }, { title: "Next" }, { title: "Fresh" }, { title: "fresh" }, { title: "Next", week: "2026-12-28" }] }, now);
    // Finished today blocks too; the same name in another week does not; a name twice in one call is added once.
    expect(withoutDuplicateTasks(listed, wanted).map((t) => `${t.title}@${t.week}`)).toEqual(["Next@2026-12-21", "Fresh@2026-12-21"]);
  });
});

describe("the assistant's finish request", () => {
  const list = [task("1", { title: "Pay invoice" }), task("2", { title: "Pay invoice", week: "2026-12-14" }), task("3", { title: "Pay invoice now" }), task("4", { title: "Shipped", done: true }), task("5", { title: "Call Liz" })];
  it("reads the request", () => {
    expect(tasksToFinish({ items: [{ title: " Pay  Invoice " }, { title: "x", week: "2026-12-14" }], remove: true })).toEqual({ remove: true, wanted: [{ title: "pay invoice" }, { title: "x", week: "2026-12-14" }] });
    expect(tasksToFinish({ items: [{ title: "a" }], remove: "yes" }).remove).toBe(false);
    for (const bad of [null, {}, { items: [] }, { items: [{}] }, { items: [{ title: "a", week: "soon" }] }, { items: Array(TASK_BATCH_MAX + 1).fill({ title: "a" }) }]) expect(() => tasksToFinish(bad)).toThrow(TaskInputError);
  });
  it("matches whole titles among open tasks only", () => {
    expect(matchTasksToFinish(list, [{ title: "pay invoice" }])).toEqual({ ids: ["1", "2"], missing: 0 });
    expect(matchTasksToFinish(list, [{ title: "pay invoice", week: "2026-12-14" }])).toEqual({ ids: ["2"], missing: 0 });
    expect(matchTasksToFinish(list, [{ title: "pay" }, { title: "shipped" }, { title: "call liz" }])).toEqual({ ids: ["5"], missing: 2 });
    // The same title named twice closes it once and counts the second as missing, as the old site did.
    expect(matchTasksToFinish(list, [{ title: "call liz" }, { title: "call liz" }])).toEqual({ ids: ["5"], missing: 1 });
  });
});

describe("the import from the old site (scripts/tasks/import-from-do.mjs)", () => {
  const ACCOUNT = "00000000-0000-4000-8000-0000000000A1";
  const account_id = ACCOUNT.toLowerCase();
  const doc = {
    version: 12,
    items: [
      { id: "a1", title: "Pay  invoice ", kind: "small", done: false, week: "2026-12-21", order: 1766500000000 },
      { id: "a2", title: "Launch", kind: "project", done: true, doneAt: 1766600000000, week: "2026-12-21", order: 1766500000001 },
      { id: "a3", title: "pay invoice", kind: "small", done: false, week: "2026-12-21", order: 3 },
      { id: "a4", title: "Already there", kind: "small", done: false, week: "2026-12-14", order: 4 },
      { id: "a5", title: "Already there", kind: "small", done: false, week: "2026-12-21", order: 5 },
      { id: "a6", title: "Bad week", kind: "small", done: false, week: "2026-12-22", order: 6 },
      { id: "a7", title: "   ", kind: "small", done: false, week: "2026-12-21", order: 7 },
      { id: "a8", title: "Odd", kind: "weird", done: false, week: "2026-12-21", order: 8 },
    ],
  };
  const there = [{ title: "already THERE", week: "2026-12-14", done: false }];

  it("leaves finished tasks out, skips duplicates (same title and week) and names what it cannot read", async () => {
    const { planImport } = await import("../../scripts/tasks/import-from-do.mjs");
    const plan = planImport(doc, ACCOUNT, there);
    expect(plan.insert).toEqual([
      { account_id, title: "Pay invoice", kind: "small", done: false, done_at: null, week: "2026-12-21", position: 1766500000000 },
      { account_id, title: "Already there", kind: "small", done: false, done_at: null, week: "2026-12-21", position: 5 },
      { account_id, title: "Odd", kind: "small", done: false, done_at: null, week: "2026-12-21", position: 8 },
    ]);
    expect(plan.finished).toEqual([{ title: "Launch", week: "2026-12-21" }]);
    expect(plan.duplicates).toEqual([{ title: "pay invoice", week: "2026-12-21" }, { title: "Already there", week: "2026-12-14" }]);
    expect(plan.invalid.map((row: { reason: string }) => row.reason)).toEqual(["week is not a Monday (YYYY-MM-DD)", "title must be 1 to 300 characters"]);
    expect(plan.overLimit).toBe(0);
    // A second run adds nothing.
    expect(planImport(doc, ACCOUNT, [...there, ...plan.insert]).insert).toEqual([]);
  });

  it("brings finished tasks when asked, with the time they were finished", async () => {
    const { planImport } = await import("../../scripts/tasks/import-from-do.mjs");
    const plan = planImport(doc, ACCOUNT, there, { includeFinished: true });
    expect(plan.finished).toEqual([]);
    expect(plan.insert.find((row: { title: string }) => row.title === "Launch")).toEqual({ account_id, title: "Launch", kind: "project", done: true, done_at: new Date(1766600000000).toISOString(), week: "2026-12-21", position: 1766500000001 });
  });

  it("keeps the old order when the order values are not positive whole numbers", async () => {
    const { importPositions, planImport } = await import("../../scripts/tasks/import-from-do.mjs");
    // Kept as they are when every one is usable.
    expect(importPositions([{ order: 30 }, { order: 10 }, { order: 20 }])).toEqual([30, 10, 20]);
    // Otherwise ranked: the same relative order, the highest order still first.
    const odd = [{ order: 2.5 }, { order: -4 }, { order: 0 }, { order: "7" }, {}, { order: 2.5 }, { order: "soon" }, { order: 1e300 }];
    const positions = importPositions(odd);
    expect(new Set(positions).size).toBe(odd.length);
    expect(positions.every((value: number) => Number.isSafeInteger(value) && value > 0)).toBe(true);
    const shown = odd.map((_, index) => index).sort((a, b) => positions[b] - positions[a]);
    // 1e300 first, then "7", then the two 2.5s in file order, 0, -4, then the ones with no usable order in file order.
    expect(shown).toEqual([7, 3, 0, 5, 2, 1, 4, 6]);
    const mixed = { items: [{ title: "B", week: "2026-12-21", order: 1.5 }, { title: "A", week: "2026-12-21", order: 9.5 }, { title: "C", week: "2026-12-21", order: -1 }] };
    const rows = planImport(mixed, ACCOUNT).insert as { title: string; position: number }[];
    expect([...rows].sort((a, b) => b.position - a.position).map((row) => row.title)).toEqual(["A", "B", "C"]);
  });

  it("says when the open tasks would pass the limit, and counts only unfinished ones", async () => {
    const { planImport } = await import("../../scripts/tasks/import-from-do.mjs");
    const open = Array.from({ length: 499 }, (_, i) => ({ title: `t${i}`, week: "2026-12-21", done: false }));
    const done = Array.from({ length: 300 }, (_, i) => ({ title: `d${i}`, week: "2026-12-21", done: true }));
    const two = { items: [{ title: "one", week: "2026-12-21", order: 1 }, { title: "two", week: "2026-12-21", order: 2 }] };
    expect(planImport(two, ACCOUNT, [...open, ...done]).overLimit).toBe(501);
    expect(planImport({ items: two.items.slice(0, 1) }, ACCOUNT, [...open, ...done]).overLimit).toBe(0);
  });

  it("refuses a file in another shape or a bad account id", async () => {
    const { planImport } = await import("../../scripts/tasks/import-from-do.mjs");
    expect(() => planImport([], ACCOUNT)).toThrow();
    expect(() => planImport({ items: "x" }, ACCOUNT)).toThrow();
    expect(() => planImport(doc, "rob")).toThrow();
  });
});
