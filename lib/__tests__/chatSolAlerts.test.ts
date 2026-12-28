import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST as change } from "@/app/api/chat/message/route";
import { POST } from "@/app/api/chat/sol/ingest/route";
import { parseSolSubject } from "@/lib/chatSol";
import { verifiedSolId } from "@/lib/chatSolWebhook";
import { solCardData } from "@/lib/chatSolCard";
import { canAccessChatRoom, canWriteChatRoom, solAlertsRoomAccess } from "@/lib/chatAccess";
import { messageRepliesOff, roomHiddenWhenLocked } from "@/lib/publicChat";
import { chatPushNotification } from "@/lib/chatPushPreview";
import { stageCopyRooms } from "@/lib/chatStageNotify";

const mock = vi.hoisted(() => ({
  after: vi.fn(),
  auth: vi.fn(),
  rpc: vi.fn(),
  publish: vi.fn(),
  db: true,
  fetch: vi.fn(),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: mock.after,
}));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mock.auth }));
vi.mock("@/lib/chatAdmin", () => ({
  requestOriginAllowed: () => true,
  createChatAdminClient: () => (mock.db ? { rpc: mock.rpc } : null),
}));
vi.mock("@/lib/chatRealtimePublish", () => ({ publishRoomEventAfterResponse: mock.publish }));

const subject = "SOL Alert. WSHP has an OPEN signal. Dec 23, 26 9:55:09 AM ET";
const other = "SOL Alert. DGNX has a NEW signal. Dec 21, 26 3:15:10 PM ET";
const body = "SOL Alert: WSHP, OPEN signal at 9:55:09 AM ET";
const rooms = ["sol-alerts", "shortscout", "ic-chat"] as const;

describe("SOL signals", () => {
  it("reads both production shapes", () => {
    expect(parseSolSubject(subject)).toEqual({
      ticker: "WSHP",
      kind: "OPEN",
      signalAt: "2026-12-23T14:55:09.000Z",
    });
    expect(parseSolSubject(other)).toEqual({ ticker: "DGNX", kind: "NEW", signalAt: "2026-12-21T20:15:10.000Z" });
  });
  it.each([
    ["Mar 8, 26 1:59:59 AM", "2026-03-08T06:59:59.000Z"],
    ["Mar 8, 26 3:00:00 AM", "2026-03-08T07:00:00.000Z"],
    ["Nov 1, 26 1:00:00 AM", "2026-11-01T05:00:00.000Z"],
    ["Nov 1, 26 2:00:00 AM", "2026-11-01T07:00:00.000Z"],
    ["Jul 1, 26 12:00:00 AM", "2026-07-01T04:00:00.000Z"],
    ["Feb 29, 00 12:00:00 PM", "2000-02-29T17:00:00.000Z"],
  ])("round trips %s", (local, expected) => {
    expect(parseSolSubject(` SOL Alert. ABCDEF.AB has a OPEN signal. ${local} ET\n`)?.signalAt).toBe(expected);
  });
  it.each([
    "Fwd: " + subject,
    subject + " extra",
    ...["wshp", "A.BBB", "ABCDEFG", "A  "].map((t) => subject.replace("WSHP", t)),
    subject.replace("OPEN", "CLOSE"),
    ...[
      "Mar 8, 26 2:00:00 AM",
      "Feb 29, 26 1:00:00 PM",
      "Dec 1, 26 13:00:00 AM",
      "Dec 1, 26 0:00:00 AM",
      "Dec 1, 26 1:60:00 PM",
      "Dec 1, 26 1:00:60 PM",
    ].map((s) => subject.replace(/Dec.* ET/, s + " ET")),
  ])("rejects %s", (s) => expect(parseSolSubject(s)).toBeNull());

  it("restricts feed access, posting, stage copies and replies", () => {
    const base = { admin: false, longboard: true, shortscout: false };
    for (const access of [
      { ...base, admin: true },
      { ...base, shortscout: true },
      { ...base, longboard: false, member: ["ic"] },
    ]) {
      expect(solAlertsRoomAccess(access)).toBe(true);
      expect(canAccessChatRoom(access, "sol-alerts")).toBe(true);
      for (const source of [{}, { apiToken: true }, { agent: true }])
        expect(canWriteChatRoom(access, "sol-alerts", source)).toBe(false);
    }
    for (const access of [
      base,
      { ...base, shortscoutMember: true },
      { ...base, member: ["rockwell"] },
      { ...base, botRooms: ["sol-alerts"] },
    ])
      expect(canAccessChatRoom(access, "sol-alerts")).toBe(false);
    expect(roomHiddenWhenLocked("sol-alerts")).toBe(true);
    expect(stageCopyRooms("webinars")).not.toContain("sol-alerts");
    expect(rooms.map((room) => messageRepliesOff(room, { bot_slug: "options" }))).toEqual([true, false, false]);
  });

  it("uses the same bot card in three rooms and the plain text for push", () => {
    for (const room of rooms) {
      expect(solCardData(room, "options", body)).toEqual({ ticker: "WSHP", kind: "OPEN", time: "9:55:09 AM ET" });
      expect(solCardData(room, "options", body.replace("OPEN", "NEW"))?.kind).toBe("NEW");
      expect(solCardData(room, null, body)).toBeNull();
    }
    expect(solCardData("options-alerts", "options", body)).toBeNull();
    expect(
      chatPushNotification({ kind: "room", room: "sol-alerts", preview: "message", body, sender: "SOL Alerts" }),
    ).toEqual({ title: "SOL Alerts", body });
  });
});

const key = Buffer.from("synthetic-test-only");
const mail = { email_id: "email-1", from: "Sender@example.test", to: ["Inbox@example.test"], subject };
const event = (changes = {}) => JSON.stringify({ type: "email.received", data: { ...mail, ...changes } });
function signed(raw: string, seconds = 0) {
  const time = String(Math.floor(Date.now() / 1000) + seconds);
  const signature = createHmac("sha256", key).update(`test-id.${time}.${raw}`).digest("base64");
  return new Headers({ "svix-id": "test-id", "svix-timestamp": time, "svix-signature": "v1," + signature });
}
function post(raw = event(), headers = signed(raw)) {
  return POST(new NextRequest("https://example.test/api/chat/sol/ingest", { method: "POST", headers, body: raw }));
}

describe("signed SOL webhook", () => {
  beforeEach(() => {
    vi.stubEnv("CHAT_SOL_WEBHOOK_SECRET", "whsec_" + key.toString("base64"));
    vi.stubEnv("CHAT_SOL_INBOX_ADDRESS", "inbox@example.test");
    vi.stubEnv("CHAT_SOL_SENDER", "sender@example.test");
    vi.stubEnv("CHAT_SOL_REQUIRE_DMARC", "0");
    vi.stubEnv("RESEND_API_KEY", "");
    vi.stubGlobal("fetch", mock.fetch);
    mock.db = true;
    mock.rpc.mockResolvedValue({ data: { posted: true, duplicate: false, messageId: "one", rooms } });
  });
  afterEach(() => {
    vi.resetAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("checks raw bytes, key, both age limits and rotated signatures", () => {
    const raw = event();
    const headers = signed(raw);
    const bytes = Buffer.from(raw);
    expect(verifiedSolId(headers, bytes, key)).toBe("test-id");
    expect(verifiedSolId(headers, bytes, Buffer.from("wrong"))).toBeNull();
    for (const age of [-301, 302]) expect(verifiedSolId(signed(raw, age), bytes, key)).toBeNull();
    headers.set("svix-signature", "v1,invalid " + headers.get("svix-signature"));
    expect(verifiedSolId(headers, bytes, key)).toBe("test-id");
    expect(verifiedSolId(headers, Buffer.from(raw + " "), key)).toBeNull();
  });
  it("bounds input and authenticates before parsing", async () => {
    expect((await post("x".repeat(32769))).status).toBe(413);
    expect((await post("bad", new Headers())).status).toBe(401);
    expect((await post(event() + " ", signed(event()))).status).toBe(401);
    for (const value of ["bad", "null", "{}", '{"type":"email.received"}'])
      expect((await post(value)).status).toBe(400);
    expect(mock.rpc).not.toHaveBeenCalled();
  });
  it.each(["CHAT_SOL_WEBHOOK_SECRET", "CHAT_SOL_INBOX_ADDRESS", "CHAT_SOL_SENDER"])(
    "requires %s",
    async (name) => {
      vi.stubEnv(name, "");
      expect((await post()).status).toBe(503);
    },
  );
  it("ignores unrelated events and addresses", async () => {
    for (const raw of ['{"type":"email.sent"}', event({ to: ["other@example.test"] })])
      expect(await (await post(raw)).json()).toEqual({ ignored: true });
    expect(mock.rpc).not.toHaveBeenCalled();
  });
  it("logs only addressed non-alerts, clipping the subject", async () => {
    for (const changes of [{ from: "else@example.test" }, { subject: "a".repeat(310) }]) {
      expect(await (await post(event(changes))).json()).toEqual({ not_an_alert: true });
      expect(mock.rpc).toHaveBeenLastCalledWith("log_chat_sol_inbox", {
        p_email_id: mail.email_id,
        p_reason: "not_an_alert",
        p_from: changes.from ?? mail.from,
        p_subject: (changes.subject ?? subject).slice(0, 300),
      });
    }
    expect(mock.fetch).not.toHaveBeenCalled();
    expect(mock.publish).not.toHaveBeenCalled();
  });
  it("publishes history for all three posts once, without publishing for skips or retries", async () => {
    expect((await post(event({ to: [], received_for: mail.to }))).status).toBe(200);
    expect(mock.rpc).toHaveBeenCalledWith("ingest_chat_sol_alert", {
      p_email_id: mail.email_id,
      p_svix_id: "test-id",
      p_ticker: "WSHP",
      p_kind: "OPEN",
      p_signal_at: "2026-12-23T14:55:09.000Z",
      p_authentication: null,
    });
    for (const data of [
      { duplicate: true },
      ...["future", "late", "flood", "paused"].map((skipped_reason) => ({ posted: false, skipped_reason })),
    ]) {
      mock.rpc.mockResolvedValueOnce({ data });
      const response = await post();
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(data);
    }
    expect(mock.publish.mock.calls).toEqual(rooms.map((room) => [room, { kind: "changed", topics: ["history"] }]));
  });
  it("publishes only to rooms that received the alert", async () => {
    mock.rpc.mockResolvedValueOnce({ data: { posted: true, rooms: ["sol-alerts", "ic-chat"] } });
    expect((await post()).status).toBe(200);
    expect(mock.publish.mock.calls.map(([room]) => room)).toEqual(["sol-alerts", "ic-chat"]);
  });
  it("requests retry on strict lookup failure without consuming the alert", async () => {
    vi.stubEnv("CHAT_SOL_REQUIRE_DMARC", "1");
    expect((await post()).status).toBe(503);
    vi.stubEnv("RESEND_API_KEY", "synthetic");
    mock.fetch
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response("bad json"));
    for (let i = 0; i < 4; i++) expect((await post()).status).toBe(503);
    expect(mock.rpc).not.toHaveBeenCalled();
    expect(mock.publish).not.toHaveBeenCalled();
  });
  it("logs an answered negative DMARC result and only ingests a pass", async () => {
    vi.stubEnv("CHAT_SOL_REQUIRE_DMARC", "1");
    vi.stubEnv("RESEND_API_KEY", "synthetic");
    for (const authentication of [null, { dmarc: "fail" }, { dmarc: "unknown" }]) {
      mock.fetch.mockResolvedValueOnce(Response.json({ authentication }));
      const response = await post();
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ skipped_reason: "dmarc" });
      expect(mock.rpc).toHaveBeenLastCalledWith("log_chat_sol_inbox", {
        p_email_id: mail.email_id,
        p_from: mail.from,
        p_subject: subject,
        p_reason: "dmarc",
      });
    }
    expect(mock.publish).not.toHaveBeenCalled();
    mock.fetch.mockResolvedValueOnce(Response.json({ authentication: { dmarc: "pass" } }));
    expect((await post()).status).toBe(200);
    expect(mock.rpc).toHaveBeenLastCalledWith(
      "ingest_chat_sol_alert",
      expect.objectContaining({ p_authentication: { dmarc: "pass" } }),
    );
    expect(mock.after).not.toHaveBeenCalled();
  });
  it("acknowledges permissive ingest before starting the lookup and stores the result afterward", async () => {
    vi.stubEnv("RESEND_API_KEY", "synthetic");
    let resolve!: (value: Response) => void;
    mock.fetch.mockReturnValueOnce(
      new Promise<Response>((done) => {
        resolve = done;
      }),
    );
    expect((await post()).status).toBe(200);
    expect(mock.rpc).toHaveBeenCalledWith(
      "ingest_chat_sol_alert",
      expect.objectContaining({ p_authentication: null }),
    );
    expect(mock.fetch).not.toHaveBeenCalled();
    const saving = mock.after.mock.calls[0][0]();
    expect(mock.rpc).toHaveBeenCalledTimes(1);
    resolve(Response.json({ authentication: { dmarc: "fail" } }));
    await saving;
    expect(mock.rpc).toHaveBeenLastCalledWith("save_chat_sol_authentication", {
      p_email_id: mail.email_id,
      p_svix_id: "test-id",
      p_authentication: { dmarc: "fail" },
    });
  });
  it("leaves permissive authentication empty on failure", async () => {
    vi.stubEnv("RESEND_API_KEY", "synthetic");
    mock.fetch.mockRejectedValueOnce(new Error());
    expect((await post()).status).toBe(200);
    await mock.after.mock.calls[0][0]();
    expect(mock.rpc).toHaveBeenCalledTimes(1);
  });
  it("reserves feed moderation for signed-in admins and refreshes all three histories", async () => {
    const messageId = "00000000-0000-4000-8000-000000000099";
    const act = (room: string, action = "delete") =>
      change(
        new NextRequest("https://example.test/api/chat/message", {
          method: "POST",
          body: JSON.stringify({ room, action, messageId }),
        }),
      );
    const auth = {
      ok: true,
      user: { id: "admin", role: "admin" },
      access: { admin: true, longboard: true, shortscout: true },
    };
    mock.auth
      .mockResolvedValueOnce({ ...auth, access: { ...auth.access, admin: false } })
      .mockResolvedValueOnce({ ...auth, apiToken: true })
      .mockResolvedValue(auth);
    expect((await act("sol-alerts")).status).toBe(403);
    expect((await act("sol-alerts")).status).toBe(403);
    expect((await act("sol-alerts", "edit")).status).toBe(403);
    expect(mock.rpc).not.toHaveBeenCalled();
    mock.rpc.mockResolvedValue({ data: { solRemoved: true, rooms, deletedId: messageId, message: null } });
    for (const room of rooms) {
      mock.publish.mockClear();
      expect((await act(room)).status).toBe(200);
      expect(mock.rpc).toHaveBeenLastCalledWith(
        "change_chat_message",
        expect.objectContaining({ p_admin: true, p_room: room, p_action: "delete" }),
      );
      expect(mock.publish.mock.calls).toEqual(
        rooms.map((target) => [target, { kind: "changed", topics: ["history"] }]),
      );
    }
    mock.publish.mockClear();
    mock.rpc.mockResolvedValueOnce({ data: { solRemoved: true, rooms: ["sol-alerts", "shortscout"], deletedId: messageId } });
    expect((await act("shortscout")).status).toBe(200);
    expect(mock.publish.mock.calls.map(([room]) => room)).toEqual(["sol-alerts", "shortscout"]);
  });
  it("requests retry on database failure", async () => {
    mock.rpc.mockRejectedValueOnce(new Error()).mockResolvedValue({ error: { message: "failed" } });
    for (const raw of [event(), event(), event({ subject: "confirm" })])
      expect((await post(raw)).status).toBe(503);
    mock.db = false;
    expect((await post()).status).toBe(503);
    expect(mock.publish).not.toHaveBeenCalled();
  });
});
