import { describe, expect, it } from "vitest";
import type { ChatTask } from "@/lib/chatTasks";
import { emptyTasksSync, queueTaskChange, shownTasks, startTasksRead, taskChangeFailed, taskChangeSaved, tasksReadAnswered, tasksReadIsCurrent, type TaskChange, type TasksSync } from "@/lib/chatTasksSync";

// How the Tasks card keeps its list in step with the server (lib/chatTasksSync.ts): a failed save
// takes back only its own change, and an old answer never replaces newer tasks.

const task = (id: string, extra: Partial<ChatTask> = {}): ChatTask => ({ id, title: id, kind: "small", done: false, doneAt: null, week: "2026-12-21", position: 0, ...extra });
const add = (id: string): TaskChange => (list) => [...list, task(id)];
const rename = (id: string, title: string): TaskChange => (list) => list.map((t) => (t.id === id ? { ...t, title } : t));
const finish = (id: string): TaskChange => (list) => list.map((t) => (t.id === id ? { ...t, done: true } : t));
const remove = (id: string): TaskChange => (list) => list.filter((t) => t.id !== id);
const titles = (sync: TasksSync) => shownTasks(sync).map((t) => t.title + (t.done ? "*" : ""));
const loaded = (...ids: string[]): TasksSync => {
  const started = startTasksRead(emptyTasksSync());
  return tasksReadAnswered(started.sync, started.ticket, ids.map((id) => task(id)));
};

describe("a failed save", () => {
  it("takes back only its own change; later changes stay on screen and are still saved", () => {
    let sync = loaded("a", "b");
    const first = queueTaskChange(sync, rename("a", "A renamed"));
    const second = queueTaskChange(first.sync, finish("b"));
    const third = queueTaskChange(second.sync, add("c"));
    sync = third.sync;
    expect(titles(sync)).toEqual(["A renamed", "b*", "c"]);

    // The first save fails while the other two are still waiting their turn.
    sync = taskChangeFailed(sync, first.key);
    expect(titles(sync)).toEqual(["a", "b*", "c"]);
    expect(sync.pending.map((p) => p.key)).toEqual([second.key, third.key]);

    sync = taskChangeSaved(sync, second.key);
    sync = taskChangeSaved(sync, third.key);
    expect(titles(sync)).toEqual(["a", "b*", "c"]);
    expect(sync.pending).toEqual([]);
    expect(sync.base.map((t) => t.id)).toEqual(["a", "b", "c"]);
  });

  it("a failure in the middle keeps the changes on both sides", () => {
    let sync = loaded("a", "b", "c");
    const one = queueTaskChange(sync, finish("a"));
    const two = queueTaskChange(one.sync, remove("b"));
    const three = queueTaskChange(two.sync, rename("c", "C!"));
    sync = taskChangeSaved(three.sync, one.key);
    sync = taskChangeFailed(sync, two.key);
    expect(titles(sync)).toEqual(["a*", "b", "C!"]);
    sync = taskChangeSaved(sync, three.key);
    expect(titles(sync)).toEqual(["a*", "b", "C!"]);
  });

  it("a failed add takes its task away, and a change queued for that task then does nothing", () => {
    let sync = loaded("a");
    const added = queueTaskChange(sync, add("new-1"));
    const renamed = queueTaskChange(added.sync, rename("new-1", "typed fast"));
    expect(titles(renamed.sync)).toEqual(["a", "typed fast"]);
    sync = taskChangeFailed(renamed.sync, added.key);
    expect(titles(sync)).toEqual(["a"]);
    sync = taskChangeFailed(sync, renamed.key);
    expect(titles(sync)).toEqual(["a"]);
  });

  it("a saved add can settle with the server's row", () => {
    let sync = loaded("a");
    const added = queueTaskChange(sync, add("new-1"));
    sync = taskChangeSaved(added.sync, added.key, (list) => [...list, task("new-1", { position: 42 })]);
    expect(shownTasks(sync).find((t) => t.id === "new-1")?.position).toBe(42);
    expect(shownTasks(sync)).toHaveLength(2);
  });

  it("ending a save twice, or one that is not waiting, changes nothing", () => {
    const sync = loaded("a");
    const queued = queueTaskChange(sync, finish("a"));
    const saved = taskChangeSaved(queued.sync, queued.key);
    expect(taskChangeSaved(saved, queued.key)).toBe(saved);
    expect(taskChangeFailed(saved, queued.key)).toBe(saved);
    expect(taskChangeFailed(saved, 999)).toBe(saved);
  });
});

describe("an answer to a read of the list", () => {
  it("is used when nothing changed since it was asked for", () => {
    let sync = loaded("a");
    const read = startTasksRead(sync);
    sync = tasksReadAnswered(read.sync, read.ticket, [task("a"), task("from-phone")]);
    expect(titles(sync)).toEqual(["a", "from-phone"]);
  });

  it("is dropped when a change was made after it was asked for, even once that change is saved", () => {
    let sync = loaded("a");
    const slow = startTasksRead(sync);
    const queued = queueTaskChange(slow.sync, add("b"));
    // Still saving: the old answer must not wipe the new task.
    expect(tasksReadIsCurrent(queued.sync, slow.ticket)).toBe(false);
    expect(titles(tasksReadAnswered(queued.sync, slow.ticket, [task("a")]))).toEqual(["a", "b"]);
    // Saved by now, but the answer was read before the save: still dropped.
    sync = taskChangeSaved(queued.sync, queued.key);
    expect(tasksReadIsCurrent(sync, slow.ticket)).toBe(false);
    expect(titles(tasksReadAnswered(sync, slow.ticket, [task("a")]))).toEqual(["a", "b"]);
    // A read asked for now is fine.
    const fresh = startTasksRead(sync);
    expect(titles(tasksReadAnswered(fresh.sync, fresh.ticket, [task("a"), task("b"), task("c")]))).toEqual(["a", "b", "c"]);
  });

  it("is dropped when it was asked for while a save was on its way, and answered after the save ended", () => {
    let sync = loaded("a");
    const queued = queueTaskChange(sync, finish("a"));
    const during = startTasksRead(queued.sync);
    sync = taskChangeSaved(during.sync, queued.key);
    // The server may have answered the read before it saw the save.
    expect(titles(tasksReadAnswered(sync, during.ticket, [task("a")]))).toEqual(["a*"]);
    const failedCase = taskChangeFailed(during.sync, queued.key);
    expect(tasksReadIsCurrent(failedCase, during.ticket)).toBe(false);
  });

  it("is dropped when a newer read was already used (answers out of order)", () => {
    let sync = loaded("a");
    const older = startTasksRead(sync);
    const newer = startTasksRead(older.sync);
    sync = tasksReadAnswered(newer.sync, newer.ticket, [task("a"), task("newest")]);
    sync = tasksReadAnswered(sync, older.ticket, [task("a")]);
    expect(titles(sync)).toEqual(["a", "newest"]);
    // The same answer delivered twice is used once.
    expect(tasksReadIsCurrent(sync, newer.ticket)).toBe(false);
  });

  it("keeps unsaved changes on top of a list it does use", () => {
    let sync = loaded("a");
    const read = startTasksRead(sync);
    sync = tasksReadAnswered(read.sync, read.ticket, [task("a"), task("b")]);
    const queued = queueTaskChange(sync, rename("b", "B!"));
    expect(titles(queued.sync)).toEqual(["a", "B!"]);
  });
});
