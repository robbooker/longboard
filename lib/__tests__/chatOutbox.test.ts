import { describe, expect, it } from "vitest";
import {
  OUTBOX_EXPIRED_REASON,
  OUTBOX_KEEP_REFUSED,
  OUTBOX_LIMIT,
  OUTBOX_TTL,
  addToOutbox,
  clearChatOutbox,
  flushOutbox,
  isNetworkError,
  markOutboxFailed,
  outboxKey,
  readOutbox,
  removeFromOutbox,
  withOutboxLock,
  type OutboxItem,
} from "@/lib/chatOutbox";
import { classifySendFailure } from "@/lib/chatOutboxRetry";

function memoryStore() {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}
const NOW = Date.parse("2026-10-15T12:00:00Z");
const item = (clientId: string, over: Partial<OutboxItem> = {}): OutboxItem => ({
  kind: "room",
  target: "main",
  body: `body ${clientId}`,
  clientId,
  createdAt: new Date(NOW - 1000).toISOString(),
  memberId: "alice",
  ...over,
});

describe("chat outbox store", () => {
  it("keeps items in the order they were typed and ignores a repeated clientId", () => {
    const store = memoryStore();
    for (const id of ["a", "b", "c"]) addToOutbox(store, item(id), NOW);
    addToOutbox(store, item("a", { body: "changed" }), NOW);
    expect(readOutbox(store, "alice", NOW).map((row) => [row.clientId, row.body])).toEqual([
      ["a", "body a"],
      ["b", "body b"],
      ["c", "body c"],
    ]);
  });

  it("scopes items to the signed-in member and clears one member on sign-out", () => {
    const store = memoryStore();
    addToOutbox(store, item("a"), NOW);
    addToOutbox(store, item("b", { memberId: "bob" }), NOW);
    expect(readOutbox(store, "alice", NOW).map((row) => row.clientId)).toEqual(["a"]);
    expect(readOutbox(store, "bob", NOW).map((row) => row.clientId)).toEqual(["b"]);
    // A row copied under the wrong member's key is never shown to that member.
    store.setItem(outboxKey("carol"), JSON.stringify([item("x", { memberId: "alice" })]));
    expect(readOutbox(store, "carol", NOW)).toEqual([]);
    clearChatOutbox(store, "alice");
    expect(readOutbox(store, "alice", NOW)).toEqual([]);
    expect(readOutbox(store, "bob", NOW)).toHaveLength(1);
    clearChatOutbox(store);
    expect(store.map.size).toBe(0);
  });

  it("at the cap never drops a waiting message: refused ones give way first, then a new one is not accepted", () => {
    const store = memoryStore();
    for (let i = 0; i < OUTBOX_LIMIT; i++) addToOutbox(store, item(`m${i}`), NOW);
    markOutboxFailed(store, "alice", "m3", "refused", NOW);
    markOutboxFailed(store, "alice", "m7", "refused", NOW);
    // Two refused items give way, oldest first, for two new messages.
    expect(addToOutbox(store, item("n1"), NOW)).toBe(true);
    expect(readOutbox(store, "alice", NOW).map((row) => row.clientId)).not.toContain("m3");
    expect(readOutbox(store, "alice", NOW).map((row) => row.clientId)).toContain("m7");
    expect(addToOutbox(store, item("n2"), NOW)).toBe(true);
    const full = readOutbox(store, "alice", NOW);
    expect(full).toHaveLength(OUTBOX_LIMIT);
    expect(full.every((row) => row.failedReason === undefined)).toBe(true);
    expect(full[0].clientId).toBe("m0");
    // Only waiting messages are left: a new one is not taken (the caller keeps it on screen), and
    // nothing that was waiting is lost.
    expect(addToOutbox(store, item("n3"), NOW)).toBe(false);
    expect(readOutbox(store, "alice", NOW).map((row) => row.clientId)).toEqual(full.map((row) => row.clientId));
  });

  it("a message that has waited 24 hours becomes Not sent (kept, never sent), and goes a week later", async () => {
    const store = memoryStore();
    addToOutbox(store, item("old"), NOW);
    addToOutbox(store, item("new", { createdAt: new Date(NOW + OUTBOX_TTL - 60_000).toISOString() }), NOW + OUTBOX_TTL - 60_000);
    const later = NOW + OUTBOX_TTL;
    const rows = readOutbox(store, "alice", later);
    expect(rows.map((row) => [row.clientId, row.failedReason])).toEqual([
      ["old", OUTBOX_EXPIRED_REASON],
      ["new", undefined],
    ]);
    expect(rows[0].body).toBe("body old");
    expect(OUTBOX_EXPIRED_REASON).toBe("This message was not sent.");
    // It is stored that way, and a delivery run leaves it alone.
    const sent: string[] = [];
    await flushOutbox({ store, memberId: "alice", kind: "room", now: () => later, send: async (row) => void sent.push(row.clientId) });
    expect(sent).toEqual(["new"]);
    expect(readOutbox(store, "alice", later).map((row) => row.clientId)).toEqual(["old"]);
    // Kept for a week from when it stopped, then removed.
    expect(readOutbox(store, "alice", later + OUTBOX_KEEP_REFUSED - 1)).toHaveLength(1);
    expect(readOutbox(store, "alice", later + OUTBOX_KEEP_REFUSED)).toEqual([]);
    expect(store.map.has(outboxKey("alice"))).toBe(false);
  });

  it("stores a parked message in the order typed", () => {
    const store = memoryStore();
    addToOutbox(store, item("b", { createdAt: new Date(NOW - 2_000).toISOString() }), NOW);
    addToOutbox(store, item("c", { createdAt: new Date(NOW - 1_000).toISOString() }), NOW);
    addToOutbox(store, item("a", { createdAt: new Date(NOW - 3_000).toISOString() }), NOW);
    expect(readOutbox(store, "alice", NOW).map((row) => row.clientId)).toEqual(["a", "b", "c"]);
  });

  it("drops malformed rows and survives broken JSON", () => {
    const store = memoryStore();
    store.setItem(outboxKey("alice"), JSON.stringify([item("ok"), { clientId: "bad" }, item("ok")]));
    expect(readOutbox(store, "alice", NOW).map((row) => row.clientId)).toEqual(["ok"]);
    store.setItem(outboxKey("alice"), "{nope");
    expect(readOutbox(store, "alice", NOW)).toEqual([]);
    expect(addToOutbox(store, item("empty", { body: "" }), NOW)).toBe(false);
  });
});

describe("chat outbox flush", () => {
  it("sends one at a time in order, reusing each clientId, removing each after success", async () => {
    const store = memoryStore();
    for (const id of ["a", "b", "c"]) addToOutbox(store, item(id), NOW);
    addToOutbox(store, item("dm1", { kind: "dm", target: "conv" }), NOW);
    const calls: string[] = [];
    let inFlight = 0;
    const result = await flushOutbox({
      store,
      memberId: "alice",
      kind: "room",
      now: () => NOW,
      send: async (row) => {
        inFlight++;
        expect(inFlight).toBe(1);
        // Still stored while it is being sent: a crash here leaves it for next time.
        expect(readOutbox(store, "alice", NOW).some((r) => r.clientId === row.clientId)).toBe(true);
        calls.push(row.clientId);
        await Promise.resolve();
        inFlight--;
      },
    });
    expect(calls).toEqual(["a", "b", "c"]);
    expect(result).toEqual({ sent: ["a", "b", "c"] });
    expect(readOutbox(store, "alice", NOW).map((row) => row.clientId)).toEqual(["dm1"]);
  });

  it("stops on the first failure and leaves it and the rest queued", async () => {
    const store = memoryStore();
    for (const id of ["a", "b", "c"]) addToOutbox(store, item(id), NOW);
    const calls: string[] = [];
    const result = await flushOutbox({
      store,
      memberId: "alice",
      kind: "room",
      now: () => NOW,
      send: async (row) => {
        calls.push(row.clientId);
        if (row.clientId === "b") throw new TypeError("Failed to fetch");
      },
    });
    expect(calls).toEqual(["a", "b"]);
    expect(result.sent).toEqual(["a"]);
    expect(result.stopped?.item.clientId).toBe("b");
    expect(isNetworkError(result.stopped?.error, true)).toBe(true);
    expect(readOutbox(store, "alice", NOW).map((row) => row.clientId)).toEqual(["b", "c"]);
    // The next run sends the same items with the same clientIds.
    const retried: string[] = [];
    await flushOutbox({
      store,
      memberId: "alice",
      kind: "room",
      now: () => NOW,
      send: async (row) => void retried.push(row.clientId),
    });
    expect(retried).toEqual(["b", "c"]);
  });

  it("never sends an item twice: skips one another tab already sent, picks up one added mid-run", async () => {
    const store = memoryStore();
    for (const id of ["a", "b", "c"]) addToOutbox(store, item(id), NOW);
    const calls: string[] = [];
    await flushOutbox({
      store,
      memberId: "alice",
      kind: "room",
      now: () => NOW,
      send: async (row) => {
        calls.push(row.clientId);
        if (row.clientId === "a") {
          removeFromOutbox(store, "alice", "b", NOW); // another tab sent "b"
          addToOutbox(store, item("d"), NOW); // typed while "a" was sending
        }
      },
    });
    expect(calls).toEqual(["a", "c", "d"]);
    expect(new Set(calls).size).toBe(calls.length);
  });

  it("does not resend an item that keeps failing within one run", async () => {
    const store = memoryStore();
    addToOutbox(store, item("a"), NOW);
    let attempts = 0;
    await flushOutbox({
      store,
      memberId: "alice",
      kind: "room",
      now: () => NOW,
      send: async () => {
        attempts++;
        throw new Error("Chat is temporarily paused.");
      },
    });
    expect(attempts).toBe(1);
  });

  it("lets a permanent failure move on without blocking the next message or another room", async () => {
    const store = memoryStore();
    addToOutbox(store, item("a1", { target: "main" }), NOW);
    addToOutbox(store, item("a2", { target: "main" }), NOW);
    addToOutbox(store, item("b1", { target: "social" }), NOW);
    const calls: string[] = [];
    const result = await flushOutbox({
      store,
      memberId: "alice",
      kind: "room",
      now: () => NOW,
      isPermanentError: (error) => classifySendFailure(error, { online: true }).kind === "permanent",
      send: async (row) => {
        calls.push(`${row.target}:${row.clientId}`);
        if (row.clientId === "a1") {
          throw Object.assign(new Error("You are not allowed to post in this room."), { status: 403 });
        }
      },
    });
    expect(calls).toEqual(["main:a1", "main:a2", "social:b1"]);
    expect(result.sent).toEqual(["a2", "b1"]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed![0].item.clientId).toBe("a1");
    expect(result.failed![0].permanent).toBe(true);
    // The refused item stays on the device, marked "Not sent" with its reason (it survives a reload).
    const kept = readOutbox(store, "alice", NOW);
    expect(kept.map((row) => row.clientId)).toEqual(["a1"]);
    expect(kept[0].failedReason).toBe("This message could not be sent.");
    expect(kept[0].body).toBe("body a1");

    // It is never sent again and never blocks a later message for the same room.
    addToOutbox(store, item("a3", { target: "main" }), NOW);
    const again: string[] = [];
    const second = await flushOutbox({
      store,
      memberId: "alice",
      kind: "room",
      now: () => NOW,
      send: async (row) => void again.push(row.clientId),
    });
    expect(again).toEqual(["a3"]);
    expect(second.sent).toEqual(["a3"]);
    expect(readOutbox(store, "alice", NOW).map((row) => row.clientId)).toEqual(["a1"]);
  });

  it("stores the server's reason with a refused item, and only marks an item that is stored", () => {
    const store = memoryStore();
    addToOutbox(store, item("a1"), NOW);
    expect(markOutboxFailed(store, "alice", "missing", "nope", NOW)).toBe(false);
    expect(markOutboxFailed(store, "alice", "a1", "Booker Stock Club is a read-only channel.", NOW)).toBe(true);
    expect(readOutbox(store, "alice", NOW)[0].failedReason).toBe("Booker Stock Club is a read-only channel.");
    // Another member's key never sees it.
    expect(readOutbox(store, "bob", NOW)).toEqual([]);
  });

  it("signed out (401): stops at once, tries nothing else and keeps every item stored unchanged", async () => {
    const store = memoryStore();
    addToOutbox(store, item("a1", { target: "main" }), NOW);
    addToOutbox(store, item("a2", { target: "main" }), NOW);
    addToOutbox(store, item("b1", { target: "social" }), NOW);
    const before = store.getItem(outboxKey("alice"));
    const calls: string[] = [];
    const verdict = (error: unknown) => classifySendFailure(error, { online: true }).kind;
    const result = await flushOutbox({
      store,
      memberId: "alice",
      kind: "room",
      now: () => NOW,
      isAuthError: (error) => verdict(error) === "auth",
      isPermanentError: (error) => verdict(error) === "permanent",
      send: async (row) => {
        calls.push(row.clientId);
        throw Object.assign(new Error("unauthenticated"), { status: 401 });
      },
    });
    expect(calls).toEqual(["a1"]);
    expect(result.authStopped).toBe(true);
    expect(result.sent).toEqual([]);
    expect(result.failed).toEqual([expect.objectContaining({ auth: true, permanent: false })]);
    expect(store.getItem(outboxKey("alice"))).toBe(before);

    // Signed in again: the same stored items go out, in order, with their original client ids.
    const sent: string[] = [];
    await flushOutbox({ store, memberId: "alice", kind: "room", now: () => NOW, send: async (row) => void sent.push(row.clientId) });
    expect(sent).toEqual(["a1", "a2", "b1"]);
    expect(readOutbox(store, "alice", NOW)).toEqual([]);
    // A different member on this device has nothing to send from it.
    const other: string[] = [];
    addToOutbox(store, item("a9"), NOW);
    await flushOutbox({ store, memberId: "bob", kind: "room", now: () => NOW, send: async (row) => void other.push(row.clientId) });
    expect(other).toEqual([]);
    expect(readOutbox(store, "alice", NOW).map((row) => row.clientId)).toEqual(["a9"]);
  });

  it("several triggers at once (timer, button, online, focus) make one request for a message", async () => {
    const store = memoryStore();
    addToOutbox(store, item("a1"), NOW);
    const inFlight = new Set<string>();
    let release = () => {};
    let requests = 0;
    const send = async () => {
      requests++;
      await new Promise<void>((resolve) => (release = resolve));
    };
    const run = () => flushOutbox({ store, memberId: "alice", kind: "room", now: () => NOW, inFlight, send });
    const all = [run(), run(), run(), run()];
    await Promise.resolve();
    expect(requests).toBe(1);
    release();
    const results = await Promise.all(all);
    expect(requests).toBe(1);
    expect(results.flatMap((result) => result.sent)).toEqual(["a1"]);
    expect(readOutbox(store, "alice", NOW)).toEqual([]);
  });

  it("keeps same-room order on temporary failure while letting another room proceed independently", async () => {
    const store = memoryStore();
    addToOutbox(store, item("a1", { target: "main" }), NOW);
    addToOutbox(store, item("a2", { target: "main" }), NOW);
    addToOutbox(store, item("b1", { target: "social" }), NOW);
    const calls: string[] = [];
    const result = await flushOutbox({
      store,
      memberId: "alice",
      kind: "room",
      now: () => NOW,
      isPermanentError: (error) => classifySendFailure(error, { online: true }).kind === "permanent",
      send: async (row) => {
        calls.push(`${row.target}:${row.clientId}`);
        if (row.clientId === "a1") {
          throw Object.assign(new Error("Service unavailable"), { status: 503 });
        }
      },
    });
    // a2 must NOT be sent before a1 succeeds or fails permanently; b1 in another room is independent.
    expect(calls).toEqual(["main:a1", "social:b1"]);
    expect(result.sent).toEqual(["b1"]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed![0].item.clientId).toBe("a1");
    expect(result.failed![0].permanent).toBe(false);
    expect(readOutbox(store, "alice", NOW).map((row) => row.clientId)).toEqual(["a1", "a2"]);

    // Retrying later reuses the exact same clientIds in same-room order.
    const retried: string[] = [];
    const second = await flushOutbox({
      store,
      memberId: "alice",
      kind: "room",
      now: () => NOW,
      isPermanentError: (error) => classifySendFailure(error, { online: true }).kind === "permanent",
      send: async (row) => {
        retried.push(row.clientId);
      },
    });
    expect(retried).toEqual(["a1", "a2"]);
    expect(second.sent).toEqual(["a1", "a2"]);
    expect(readOutbox(store, "alice", NOW)).toEqual([]);
  });

  it("never starts a second attempt while one is in flight and preserves same-room order", async () => {
    const store = memoryStore();
    addToOutbox(store, item("a1", { target: "main" }), NOW);
    addToOutbox(store, item("a2", { target: "main" }), NOW);
    addToOutbox(store, item("b1", { target: "social" }), NOW);
    const inFlight = new Set<string>();
    const started: string[] = [];
    let releaseA1!: () => void;
    let a1Entered!: () => void;
    const a1Ready = new Promise<void>((resolve) => {
      a1Entered = resolve;
    });

    const firstRun = flushOutbox({
      store,
      memberId: "alice",
      kind: "room",
      target: "main",
      inFlight,
      now: () => NOW,
      send: async (row) => {
        started.push(`run1:${row.clientId}`);
        if (row.clientId === "a1") {
          a1Entered();
          await new Promise<void>((resolve) => {
            releaseA1 = resolve;
          });
        }
      },
    });

    await a1Ready;
    // While a1 is still unresolved, a concurrent flush must not retry a1 or send a2 ahead of a1,
    // while b1 in another room is still free to send.
    const secondRun = await flushOutbox({
      store,
      memberId: "alice",
      kind: "room",
      inFlight,
      now: () => NOW,
      send: async (row) => {
        started.push(`run2:${row.clientId}`);
      },
    });
    expect(secondRun.sent).toEqual(["b1"]);
    expect(started).toEqual(["run1:a1", "run2:b1"]);

    releaseA1();
    const firstResult = await firstRun;
    expect(firstResult.sent).toEqual(["a1", "a2"]);
    expect(started).toEqual(["run1:a1", "run2:b1", "run1:a2"]);
  });
});

describe("chat outbox lock and errors", () => {
  it("lets only one flush run at a time with the storage lease", async () => {
    const store = memoryStore();
    let release!: () => void;
    const first = withOutboxLock("x", () => new Promise<void>((resolve) => (release = resolve)), {
      locks: null,
      store,
      now: () => NOW,
    });
    const second = await withOutboxLock("x", async () => {}, { locks: null, store, now: () => NOW });
    expect(second).toBe(false);
    release();
    expect(await first).toBe(true);
    expect(await withOutboxLock("x", async () => {}, { locks: null, store, now: () => NOW })).toBe(true);
  });

  it("takes over a lease left by a closed tab after it expires", async () => {
    const store = memoryStore();
    store.setItem("longboard-chat-outbox-v1:lock:x", JSON.stringify({ at: NOW - 60_000, token: "old" }));
    expect(await withOutboxLock("x", async () => {}, { locks: null, store, now: () => NOW })).toBe(true);
  });

  it("uses Web Locks when available and skips when the lock is held", async () => {
    const held = new Set<string>();
    const locks = {
      request: async (
        name: string,
        _options: { ifAvailable: boolean },
        callback: (lock: unknown) => Promise<boolean>,
      ) => {
        if (held.has(name)) return callback(null);
        held.add(name);
        try {
          return await callback({ name });
        } finally {
          held.delete(name);
        }
      },
    };
    let ran = 0;
    let inner: boolean | undefined;
    await withOutboxLock(
      "y",
      async () => {
        ran++;
        inner = await withOutboxLock("y", async () => void ran++, { locks });
      },
      { locks },
    );
    expect(ran).toBe(1);
    expect(inner).toBe(false);
  });

  it("treats only connection failures as network errors", () => {
    expect(isNetworkError(new TypeError("Failed to fetch"), true)).toBe(true);
    expect(isNetworkError(new TypeError("Load failed"), true)).toBe(true);
    expect(isNetworkError(new TypeError("NetworkError when attempting to fetch resource."), true)).toBe(
      true,
    );
    expect(isNetworkError(new Error("Chat is temporarily paused."), true)).toBe(false);
    expect(isNetworkError(new TypeError("x is undefined"), true)).toBe(false);
    expect(isNetworkError(new Error("anything"), false)).toBe(true);
  });
});
