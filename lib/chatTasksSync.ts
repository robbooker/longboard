// Tasks: how the card keeps what it shows in step with the server. Pure, so it can be tested.
//
// The card shows `base` (the list as the server last confirmed it) with every change that is
// still being saved applied on top, in the order they were made. So:
//  * a save that fails takes away only its own change; changes made after it stay on screen and
//    are still saved;
//  * a read of the list that was asked for before the latest change (made, saved or failed)
//    is thrown away, as is one that arrives while a change is still being saved, or after a
//    newer read was already used. A slow answer can never put older tasks back.
import type { ChatTask } from "@/lib/chatTasks";

export type TaskChange = (list: ChatTask[]) => ChatTask[];

export type TasksSync = {
  base: ChatTask[];
  pending: { key: number; apply: TaskChange }[];
  /** Goes up with every local change and every save that ends, either way. */
  changes: number;
  /** How many reads were started, and the newest one whose answer was used. */
  reads: number;
  usedRead: number;
};

export type TasksReadTicket = { read: number; changes: number };

export const emptyTasksSync = (): TasksSync => ({ base: [], pending: [], changes: 0, reads: 0, usedRead: 0 });

/** What the card shows: the confirmed list with every unsaved change on top. */
export function shownTasks(sync: TasksSync): ChatTask[] {
  return sync.pending.reduce((list, change) => change.apply(list), sync.base);
}

/** A change made on screen, waiting to be saved. Its key names it when the save ends. */
export function queueTaskChange(sync: TasksSync, apply: TaskChange): { sync: TasksSync; key: number } {
  const key = sync.changes + 1;
  return { key, sync: { ...sync, changes: key, pending: [...sync.pending, { key, apply }] } };
}

/**
 * The save went through: the change becomes part of the confirmed list. `settle` replaces the
 * change's own effect when the server's answer says more (a new task's real row).
 */
export function taskChangeSaved(sync: TasksSync, key: number, settle?: TaskChange): TasksSync {
  const change = sync.pending.find((item) => item.key === key);
  if (!change) return sync;
  return { ...sync, changes: sync.changes + 1, base: (settle ?? change.apply)(sync.base), pending: sync.pending.filter((item) => item.key !== key) };
}

/** The save failed: only that change is taken back. Later changes stay. */
export function taskChangeFailed(sync: TasksSync, key: number): TasksSync {
  if (!sync.pending.some((item) => item.key === key)) return sync;
  return { ...sync, changes: sync.changes + 1, pending: sync.pending.filter((item) => item.key !== key) };
}

/** A read of the list is about to be asked for. */
export function startTasksRead(sync: TasksSync): { sync: TasksSync; ticket: TasksReadTicket } {
  const read = sync.reads + 1;
  return { sync: { ...sync, reads: read }, ticket: { read, changes: sync.changes } };
}

/** May this read's answer be used? Not while a change is unsaved, not if anything changed since it was asked for, not after a newer read. */
export function tasksReadIsCurrent(sync: TasksSync, ticket: TasksReadTicket): boolean {
  return sync.pending.length === 0 && ticket.changes === sync.changes && ticket.read > sync.usedRead;
}

/** The read's answer arrived: used if it is still current, otherwise ignored. */
export function tasksReadAnswered(sync: TasksSync, ticket: TasksReadTicket, tasks: ChatTask[]): TasksSync {
  return tasksReadIsCurrent(sync, ticket) ? { ...sync, base: tasks, usedRead: ticket.read } : sync;
}
