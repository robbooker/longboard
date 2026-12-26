"use client";
// Tasks: the signed-in member's own weekly task list, on a chat page, a Six card or a Quad pane.
// Who gets it is decided on the server (lib/chatTasksAccess.ts); this file only draws the list
// the routes hand it. The rules (weeks, order, what still shows) are lib/chatTasks.ts.
import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent, type KeyboardEvent } from "react";
import {
  TASK_TITLE_MAX,
  compareTasks,
  currentTaskWeek,
  movedTaskOrder,
  shiftTaskWeek,
  taskStillListed,
  taskWeekRange,
  tasksInGroup,
  tasksToCarry,
  tidyTaskTitle,
  topTaskPosition,
  type ChatTask,
  type TaskKind,
} from "@/lib/chatTasks";
import { emptyTasksSync, queueTaskChange, shownTasks, startTasksRead, taskChangeFailed, taskChangeSaved, tasksReadAnswered, tasksReadIsCurrent, type TaskChange, type TasksSync } from "@/lib/chatTasksSync";
import styles from "./TasksApp.module.css";

const API = "/api/chat/tasks";
const REFRESH_EVERY_MS = 45_000;
const TOAST_MS = 6_000;
const KIND_NAME: Record<TaskKind, string> = { small: "Small thing", project: "Project" };

export type TasksAppProps = {
  /** Compact mode when rendered inside a Quad pane or Six card. */
  compact?: boolean;
  /** When false (hidden pane or tab), refreshing pauses. Defaults to true. */
  visible?: boolean;
};

type Toast = { id: number; text: string; bad?: boolean; undo?: () => void };
type Load = "loading" | "ready" | "error" | "denied";

async function call(path: string, method: string, body?: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(API + path, {
    method,
    cache: "no-store",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(String(response.status));
  return (await response.json()) as Record<string, unknown>;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export default function TasksApp({ compact = false, visible = true }: TasksAppProps) {
  const [load, setLoad] = useState<Load>("loading");
  const [tasks, setTasks] = useState<ChatTask[]>([]);
  const [thisWeek, setThisWeek] = useState(() => currentTaskWeek());
  const [week, setWeek] = useState(thisWeek);
  const [editing, setEditing] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);

  /** The confirmed list and the changes still being saved (lib/chatTasksSync.ts); `tasks` is what it shows. */
  const sync = useRef<TasksSync>(emptyTasksSync());
  const commit = useCallback((next: TasksSync) => {
    sync.current = next;
    setTasks(shownTasks(next));
  }, []);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  /** Saves run one after another, in the order they were made. */
  const queue = useRef<Promise<void>>(Promise.resolve());
  /** A save failed: read the list again as soon as nothing is left to save. */
  const rereadDue = useRef(false);
  /** A task added a moment ago is known by a temporary id until the server names it. */
  const realIds = useRef(new Map<string, string>());
  const tempCount = useRef(0);
  const toastCount = useRef(0);

  const say = useCallback((text: string, options: { bad?: boolean; undo?: () => void } = {}) => {
    setToast({ id: ++toastCount.current, text, ...options });
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast((shown) => (shown?.id === toast.id ? null : shown)), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  const refresh = useCallback(async (first = false) => {
    const started = startTasksRead(sync.current);
    sync.current = started.sync;
    try {
      const response = await fetch(API, { cache: "no-store" });
      if (response.status === 404 || response.status === 401) {
        if (first) setLoad("denied");
        return;
      }
      if (!response.ok) throw new Error(String(response.status));
      const body = (await response.json()) as { week?: string; tasks?: ChatTask[] };
      // An answer older than the latest change on screen (or than a newer read) is dropped.
      if (!tasksReadIsCurrent(sync.current, started.ticket)) {
        // Read again: now if nothing is being saved, otherwise as soon as the saves are through.
        if (sync.current.pending.length === 0 && started.ticket.read === sync.current.reads) void refresh(first);
        else rereadDue.current = true;
        return;
      }
      commit(tasksReadAnswered(sync.current, started.ticket, Array.isArray(body.tasks) ? body.tasks : []));
      if (typeof body.week === "string") {
        setThisWeek((before) => {
          // The week turned while the card was open on "this week": follow it.
          if (before !== body.week) setWeek((shown) => (shown === before ? (body.week as string) : shown));
          return body.week as string;
        });
      }
      setLoad("ready");
    } catch {
      if (first) setLoad("error");
    }
  }, [commit]);

  useEffect(() => {
    void refresh(true);
  }, [refresh]);

  // Keep devices in step: read again when the card comes back into view, and now and then while it shows.
  useEffect(() => {
    if (!visible || load !== "ready") return;
    const again = () => {
      if (!document.hidden && sync.current.pending.length === 0 && editingRef.current === null) void refresh();
    };
    const timer = setInterval(again, REFRESH_EVERY_MS);
    document.addEventListener("visibilitychange", again);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", again);
    };
  }, [visible, load, refresh]);

  /**
   * Shows a change at once, then saves it. If the save fails, only that change is taken back
   * (later ones stay and are still saved), and the list is read again once nothing is left to save.
   * `save` may return what the confirmed list should hold in place of the change's own effect.
   */
  const change = useCallback(
    (apply: TaskChange, save: (real: (id: string) => string) => Promise<TaskChange | void>) => {
      const queued = queueTaskChange(sync.current, apply);
      commit(queued.sync);
      queue.current = queue.current.then(async () => {
        try {
          const settle = await save((id) => realIds.current.get(id) ?? id);
          commit(taskChangeSaved(sync.current, queued.key, settle ?? undefined));
        } catch {
          commit(taskChangeFailed(sync.current, queued.key));
          rereadDue.current = true;
          say("That did not save, so it was put back.", { bad: true });
        }
        if (rereadDue.current && sync.current.pending.length === 0) {
          rereadDue.current = false;
          await refresh();
        }
      });
    },
    [commit, refresh, say],
  );

  const addTask = useCallback(
    (title: string, kind: TaskKind, toWeek: string, from?: ChatTask) => {
      const tempId = `new-${++tempCount.current}`;
      const position = from?.position ?? topTaskPosition(shownTasks(sync.current));
      const draft: ChatTask = { id: tempId, title, kind, done: from?.done ?? false, doneAt: from?.done ? new Date().toISOString() : null, week: toWeek, position };
      change(
        (list) => [...list, draft],
        async () => {
          const body = await call("", "POST", { title, kind, week: toWeek, ...(from ? { position: from.position, done: from.done } : {}) });
          const saved = body.task as ChatTask;
          realIds.current.set(tempId, saved.id);
          // The row keeps its temporary id on screen (changes already queued for it name that id).
          return (list) => [...list, { ...saved, id: tempId }];
        },
      );
    },
    [change],
  );

  const patchTask = useCallback(
    (id: string, patch: Partial<Pick<ChatTask, "title" | "kind" | "week" | "done">>) => {
      change(
        (list) => list.map((task) => (task.id === id ? { ...task, ...patch, ...(patch.done === undefined ? {} : { doneAt: patch.done ? new Date().toISOString() : null }) } : task)),
        async (real) => {
          await call(`/${real(id)}`, "PATCH", patch);
        },
      );
    },
    [change],
  );

  const removeTask = useCallback(
    (task: ChatTask) => {
      change(
        (list) => list.filter((item) => item.id !== task.id),
        async (real) => {
          await call(`/${real(task.id)}`, "DELETE");
        },
      );
      say("Task removed.", { undo: () => addTask(task.title, task.kind, task.week, task) });
    },
    [addTask, change, say],
  );

  const reorder = useCallback(
    (kind: TaskKind, ids: string[]) => {
      const inWeek = week;
      change(
        (list) => {
          const group = tasksInGroup(list, inWeek, kind).filter((task) => !task.done);
          if (!group.length) return list;
          const top = Math.max(...group.map((task) => task.position), group.length);
          const place = new Map(ids.filter((id) => group.some((task) => task.id === id)).map((id, index) => [id, top - index]));
          return list.map((task) => (place.has(task.id) ? { ...task, position: place.get(task.id)! } : task));
        },
        async (real) => {
          await call("/reorder", "POST", { week: inWeek, kind, ids: ids.map(real) });
        },
      );
    },
    [change, week],
  );

  const carry = useCallback(() => {
    const toWeek = week;
    const count = tasksToCarry(shownTasks(sync.current), toWeek).length;
    if (!count) return;
    change(
      (list) => list.map((task) => (!task.done && task.week < toWeek ? { ...task, week: toWeek } : task)),
      async () => {
        await call("/carry", "POST", { week: toWeek });
      },
    );
    say(`Moved ${plural(count, "task", "tasks")} into this week.`);
  }, [change, say, week]);

  const clearDone = useCallback(() => {
    const inWeek = week;
    const count = shownTasks(sync.current).filter((task) => task.done && task.week === inWeek && taskStillListed(task)).length;
    if (!count) return;
    change(
      (list) => list.filter((task) => !(task.done && task.week === inWeek)),
      async () => {
        await call("/clear-done", "POST", { week: inWeek });
      },
    );
    say(`Cleared ${plural(count, "finished task", "finished tasks")}.`);
  }, [change, say, week]);

  const drop = (kind: TaskKind, targetId: string) => {
    const from = dragging;
    setDragging(null);
    setDropOn(null);
    if (!from || from === targetId) return;
    const ids = tasksInGroup(shownTasks(sync.current), week, kind).filter((task) => !task.done).map((task) => task.id);
    const at = ids.indexOf(from);
    const to = ids.indexOf(targetId);
    if (at < 0 || to < 0) return;
    ids.splice(at, 1);
    ids.splice(to, 0, from);
    reorder(kind, ids);
  };

  if (load === "denied") return null;

  const shown = tasks.filter((task) => taskStillListed(task));
  const nextWeek = shiftTaskWeek(week, 1);
  const waiting = tasksToCarry(shown, week).length;
  const doneHere = shown.filter((task) => task.done && task.week === week).length;
  const upcoming = shown.filter((task) => task.week === nextWeek).sort((a, b) => (a.kind === b.kind ? compareTasks(a, b) : a.kind === "small" ? -1 : 1));

  const row = (task: ChatTask, group: ChatTask[] | null) => {
    const canMove = !!group && !task.done;
    const open = canMove ? group.filter((item) => !item.done) : [];
    const place = open.findIndex((item) => item.id === task.id);
    return (
      <li
        key={task.id}
        className={styles.row}
        data-task={task.title}
        data-task-kind={task.kind}
        data-done={task.done ? "true" : "false"}
        data-dragging={dragging === task.id ? "true" : undefined}
        data-drop={dropOn === task.id && dragging !== task.id ? "true" : undefined}
        draggable={canMove && editing !== task.id}
        onDragStart={canMove ? (event: DragEvent<HTMLLIElement>) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", task.title); setDragging(task.id); } : undefined}
        onDragOver={canMove && dragging && open.some((item) => item.id === dragging) ? (event: DragEvent<HTMLLIElement>) => { event.preventDefault(); if (dropOn !== task.id) setDropOn(task.id); } : undefined}
        onDrop={canMove ? (event: DragEvent<HTMLLIElement>) => { event.preventDefault(); drop(task.kind, task.id); } : undefined}
        onDragEnd={() => { setDragging(null); setDropOn(null); }}
      >
        {canMove && <span className={styles.grip} aria-hidden="true" data-task-grip>⋮⋮</span>}
        <button
          type="button"
          role="checkbox"
          aria-checked={task.done}
          aria-label={`${task.done ? "Mark not done" : "Mark done"}: ${task.title}`}
          className={styles.check}
          data-task-check
          onClick={() => patchTask(task.id, { done: !task.done })}
        >
          <svg viewBox="0 0 16 16" fill="none" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 8.5l3 3 7-7" /></svg>
        </button>
        {editing === task.id ? (
          <EditTitle
            task={task}
            nextWeek={shiftTaskWeek(task.week, 1)}
            onDone={(title) => {
              setEditing(null);
              if (title && title !== task.title) patchTask(task.id, { title });
            }}
            onKind={() => { setEditing(null); patchTask(task.id, { kind: task.kind === "small" ? "project" : "small" }); }}
            onNextWeek={() => { setEditing(null); patchTask(task.id, { week: shiftTaskWeek(task.week, 1) }); }}
          />
        ) : (
          <button type="button" className={styles.title} title="Click to edit" data-task-title onClick={() => setEditing(task.id)}>
            {task.title}
          </button>
        )}
        {!group && editing !== task.id && <span className={styles.tag} data-kind={task.kind}>{KIND_NAME[task.kind]}</span>}
        {editing !== task.id && (
          <span className={styles.actions}>
            {canMove && open.length > 1 && (
              <>
                <button type="button" className={styles.icon} aria-label={`Move up: ${task.title}`} data-task-up disabled={place <= 0} onClick={() => { const ids = movedTaskOrder(group, task.id, -1); if (ids) reorder(task.kind, ids); }}>↑</button>
                <button type="button" className={styles.icon} aria-label={`Move down: ${task.title}`} data-task-down disabled={place < 0 || place >= open.length - 1} onClick={() => { const ids = movedTaskOrder(group, task.id, 1); if (ids) reorder(task.kind, ids); }}>↓</button>
              </>
            )}
            <button type="button" className={styles.icon} aria-label={`Delete: ${task.title}`} data-task-delete onClick={() => removeTask(task)}>×</button>
          </span>
        )}
      </li>
    );
  };

  const section = (kind: TaskKind, heading: string, empty: string) => {
    const group = tasksInGroup(shown, week, kind);
    const done = group.filter((task) => task.done).length;
    return (
      <section className={styles.group} data-tasks-group={kind} aria-label={heading}>
        <header className={styles.groupHead}>
          <h3>{heading}</h3>
          {group.length > 0 && <span className={styles.count} data-tasks-count>{done} of {group.length} done</span>}
        </header>
        {group.length ? <ul className={styles.list}>{group.map((task) => row(task, group))}</ul> : load === "ready" && <p className={styles.empty}>{empty}</p>}
      </section>
    );
  };

  return (
    <div className={styles.root} data-tasks-app data-compact={compact ? "true" : "false"}>
      <div className={styles.scroll}>
        <header className={styles.head}>
          <div className={styles.weekTitle}>
            <h2 data-tasks-week={week}>{week === thisWeek ? "This week" : week === shiftTaskWeek(thisWeek, 1) ? "Next week" : week === shiftTaskWeek(thisWeek, -1) ? "Last week" : "Week of"}</h2>
            <p>{taskWeekRange(week)}</p>
          </div>
          <div className={styles.weekNav}>
            <button type="button" className={styles.navBtn} aria-label="Previous week" data-tasks-prev onClick={() => setWeek((shownWeek) => shiftTaskWeek(shownWeek, -1))}>‹</button>
            <button type="button" className={styles.navBtn} data-tasks-today disabled={week === thisWeek} onClick={() => setWeek(thisWeek)}>This week</button>
            <button type="button" className={styles.navBtn} aria-label="Next week" data-tasks-next onClick={() => setWeek((shownWeek) => shiftTaskWeek(shownWeek, 1))}>›</button>
          </div>
        </header>

        {load === "loading" && <p className={styles.note} role="status">Loading your tasks…</p>}
        {load === "error" && (
          <p className={styles.note} role="alert">
            Your tasks did not load. <button type="button" className={styles.link} onClick={() => { setLoad("loading"); void refresh(true); }}>Try again</button>
          </p>
        )}

        {load === "ready" && (
          <>
            <AddTask label="Add a task" placeholder="Add a task…" onAdd={(title, kind) => addTask(title, kind, week)} />
            {waiting > 0 && (
              <p className={styles.carry} data-tasks-carry>
                <span>{plural(waiting, "unfinished task", "unfinished tasks")} from earlier weeks.</span>
                <button type="button" className={styles.link} onClick={carry}>{week === thisWeek ? "Carry into this week" : "Carry into this one"}</button>
              </p>
            )}
            {section("small", "Small things", "Nothing here yet.")}
            {section("project", "Projects", "No projects yet.")}
            {doneHere > 0 && (
              <p className={styles.foot}>
                <button type="button" className={styles.link} data-tasks-clear onClick={clearDone}>Clear finished</button>
              </p>
            )}
            <section className={`${styles.group} ${styles.upcoming}`} data-tasks-group="next" aria-label="The week after">
              <header className={styles.groupHead}>
                <h3>{week === thisWeek ? "Next week" : "The week after"}</h3>
                <span className={styles.count}>{taskWeekRange(nextWeek)}</span>
              </header>
              <AddTask label="Add a task for the week after" placeholder="Something for later…" onAdd={(title, kind) => addTask(title, kind, nextWeek)} />
              {upcoming.length > 0 && <ul className={styles.list}>{upcoming.map((task) => row(task, null))}</ul>}
            </section>
          </>
        )}
      </div>
      <div className={styles.toastWrap} role="status" aria-live="polite">
        {toast && (
          <div className={styles.toast} data-bad={toast.bad ? "true" : undefined} data-tasks-toast>
            <span>{toast.text}</span>
            {toast.undo && <button type="button" className={styles.link} data-tasks-undo onClick={() => { toast.undo?.(); setToast(null); }}>Undo</button>}
          </div>
        )}
      </div>
    </div>
  );
}

function AddTask({ label, placeholder, onAdd }: { label: string; placeholder: string; onAdd: (title: string, kind: TaskKind) => void }) {
  const [text, setText] = useState("");
  const [kind, setKind] = useState<TaskKind>("small");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const title = tidyTaskTitle(text);
    if (!title) return;
    setText("");
    onAdd(title, kind);
  };
  return (
    <form className={styles.add} onSubmit={submit} autoComplete="off" data-tasks-add>
      <input className={styles.input} type="text" value={text} maxLength={TASK_TITLE_MAX} placeholder={placeholder} aria-label={label} enterKeyHint="done" onChange={(event) => setText(event.target.value)} />
      <div className={styles.kinds} role="group" aria-label="Kind of task">
        {(["small", "project"] as const).map((option) => (
          <button key={option} type="button" className={styles.kind} aria-pressed={kind === option} data-tasks-kind={option} onClick={() => setKind(option)}>
            {KIND_NAME[option]}
          </button>
        ))}
      </div>
      <button type="submit" className={styles.primary} disabled={!tidyTaskTitle(text)}>Add</button>
    </form>
  );
}

function EditTitle({ task, nextWeek, onDone, onKind, onNextWeek }: { task: ChatTask; nextWeek: string; onDone: (title: string | null) => void; onKind: () => void; onNextWeek: () => void }) {
  const [text, setText] = useState(task.title);
  const closed = useRef(false);
  const finish = (title: string | null) => {
    if (closed.current) return;
    closed.current = true;
    onDone(title);
  };
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") finish(tidyTaskTitle(text));
    if (event.key === "Escape") finish(null);
  };
  // A press on one of the two buttons keeps the field's focus, so its blur does not close the editor under them.
  return (
    <span className={styles.editor}>
      <input className={styles.input} autoFocus value={text} maxLength={TASK_TITLE_MAX} aria-label={`Edit: ${task.title}`} data-task-edit onChange={(event) => setText(event.target.value)} onKeyDown={keys} onBlur={(event) => { if (!event.currentTarget.parentElement?.contains(event.relatedTarget)) finish(tidyTaskTitle(text)); }} />
      {!task.done && (
        <>
          <button type="button" className={styles.kind} data-task-switch-kind onMouseDown={(event) => event.preventDefault()} onClick={() => { closed.current = true; onKind(); }}>
            {task.kind === "small" ? "Make it a project" : "Make it a small thing"}
          </button>
          <button type="button" className={styles.kind} data-task-next-week title={`Week of ${taskWeekRange(nextWeek)}`} onMouseDown={(event) => event.preventDefault()} onClick={() => { closed.current = true; onNextWeek(); }}>
            Move a week later
          </button>
        </>
      )}
    </span>
  );
}
