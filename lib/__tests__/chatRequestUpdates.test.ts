// #618 Request Updates: reply body formatting, declined reason rules, deterministic ids,
// validation, and RPC error mapping. No real database.
import { describe, expect, it, vi } from "vitest";
import {
  parseRequestUpdate,
  postRequestUpdate,
  requestUpdateBody,
  requestUpdateMessageId,
  REQUEST_UPDATE_REASON_MAX,
  type RequestStatus,
} from "@/lib/chatRequestUpdates";
import { isReservedChatName } from "@/lib/publicChat";

const PARENT = "11111111-2222-4333-8444-555555555555";
const OTHER_PARENT = "22222222-3333-4444-8555-666666666666";
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("requestUpdateBody", () => {
  it("formats the four statuses exactly", () => {
    expect(requestUpdateBody("added", 618)).toEqual({
      ok: true,
      value: "Added to the list as #618.",
    });
    expect(requestUpdateBody("working", 618)).toEqual({
      ok: true,
      value: "#618 is being worked on.",
    });
    expect(requestUpdateBody("done", 618)).toEqual({
      ok: true,
      value: "#618 is done and live.",
    });
    expect(requestUpdateBody("declined", 618, "Needs a data licence we don't have")).toEqual({
      ok: true,
      value: "#618 can't be done: Needs a data licence we don't have",
    });
  });

  it("enforces declined reason trimming, single spaces, requirement, and 500-char limit", () => {
    expect(requestUpdateBody("declined", 618)).toEqual({ ok: false, error: "reason_required" });
    expect(requestUpdateBody("declined", 618, "")).toEqual({ ok: false, error: "reason_required" });
    expect(requestUpdateBody("declined", 618, "  \n\t  ")).toEqual({
      ok: false,
      error: "reason_required",
    });
    expect(requestUpdateBody("declined", 618, "  Needs\t\ta   data\n\nlicence  ")).toEqual({
      ok: true,
      value: "#618 can't be done: Needs a data licence",
    });

    const exact = "a".repeat(REQUEST_UPDATE_REASON_MAX);
    expect(requestUpdateBody("declined", 618, `  ${exact}  `)).toEqual({
      ok: true,
      value: `#618 can't be done: ${exact}`,
    });
    expect(requestUpdateBody("declined", 618, "a".repeat(REQUEST_UPDATE_REASON_MAX + 1))).toEqual({
      ok: false,
      error: "reason_too_long",
    });
  });

  it("rejects invalid ticket numbers and statuses", () => {
    expect(requestUpdateBody("added", 0)).toEqual({ ok: false, error: "invalid_ticket" });
    expect(requestUpdateBody("added", -5)).toEqual({ ok: false, error: "invalid_ticket" });
    expect(requestUpdateBody("added", 1.5)).toEqual({ ok: false, error: "invalid_ticket" });
    expect(requestUpdateBody("nope" as RequestStatus, 618)).toEqual({
      ok: false,
      error: "invalid_status",
    });
  });
});

describe("requestUpdateMessageId", () => {
  it("is a stable v4 UUID and differs by status, ticket, and parent", () => {
    const statuses: RequestStatus[] = ["added", "working", "done", "declined"];
    const byStatus = statuses.map((status) => requestUpdateMessageId(PARENT, 618, status));
    expect(new Set(byStatus).size).toBe(statuses.length);
    for (const id of byStatus) expect(id).toMatch(UUID_V4);

    // Stable across calls and parent UUID casing.
    expect(requestUpdateMessageId(PARENT, 618, "added")).toBe(
      requestUpdateMessageId(PARENT.toUpperCase(), 618, "added"),
    );

    // Differs by ticket number and parent message id.
    expect(requestUpdateMessageId(PARENT, 618, "added")).not.toBe(
      requestUpdateMessageId(PARENT, 619, "added"),
    );
    expect(requestUpdateMessageId(PARENT, 618, "added")).not.toBe(
      requestUpdateMessageId(OTHER_PARENT, 618, "added"),
    );
  });
});

describe("parseRequestUpdate", () => {
  it("parses valid requests and computes deterministic messageId", () => {
    const parsed = parseRequestUpdate({
      messageId: PARENT.toUpperCase(),
      ticketNumber: 618,
      status: "declined",
      reason: "  Needs   a\nlicence  ",
    });
    expect(parsed).toEqual({
      ok: true,
      value: {
        parentMessageId: PARENT,
        messageId: requestUpdateMessageId(PARENT, 618, "declined"),
        ticketNumber: 618,
        status: "declined",
        reason: "Needs a licence",
        body: "#618 can't be done: Needs a licence",
      },
    });

    const added = parseRequestUpdate({
      messageId: PARENT,
      ticketNumber: 42,
      status: "added",
    });
    expect(added).toEqual({
      ok: true,
      value: {
        parentMessageId: PARENT,
        messageId: requestUpdateMessageId(PARENT, 42, "added"),
        ticketNumber: 42,
        status: "added",
        body: "Added to the list as #42.",
      },
    });
  });

  it("rejects bad inputs with short error codes", () => {
    expect(parseRequestUpdate(null)).toEqual({ ok: false, error: "invalid_request" });
    expect(parseRequestUpdate([])).toEqual({ ok: false, error: "invalid_request" });
    expect(parseRequestUpdate({ messageId: "not-a-uuid", ticketNumber: 618, status: "added" })).toEqual({
      ok: false,
      error: "invalid_message_id",
    });
    expect(parseRequestUpdate({ messageId: PARENT, ticketNumber: 0, status: "added" })).toEqual({
      ok: false,
      error: "invalid_ticket",
    });
    expect(parseRequestUpdate({ messageId: PARENT, ticketNumber: -1, status: "added" })).toEqual({
      ok: false,
      error: "invalid_ticket",
    });
    expect(parseRequestUpdate({ messageId: PARENT, ticketNumber: 1.2, status: "added" })).toEqual({
      ok: false,
      error: "invalid_ticket",
    });
    expect(parseRequestUpdate({ messageId: PARENT, ticketNumber: "618", status: "added" })).toEqual({
      ok: false,
      error: "invalid_ticket",
    });
    expect(parseRequestUpdate({ messageId: PARENT, ticketNumber: 618, status: "closed" })).toEqual({
      ok: false,
      error: "invalid_status",
    });
    expect(parseRequestUpdate({ messageId: PARENT, ticketNumber: 618, status: "declined" })).toEqual({
      ok: false,
      error: "reason_required",
    });
    expect(
      parseRequestUpdate({ messageId: PARENT, ticketNumber: 618, status: "declined", reason: 123 }),
    ).toEqual({ ok: false, error: "invalid_reason" });
    expect(
      parseRequestUpdate({
        messageId: PARENT,
        ticketNumber: 618,
        status: "declined",
        reason: "x".repeat(501),
      }),
    ).toEqual({ ok: false, error: "reason_too_long" });
  });
});

describe("postRequestUpdate", () => {
  it("calls post_chat_request_update and maps posted, duplicate, and errors", async () => {
    const parsed = parseRequestUpdate({ messageId: PARENT, ticketNumber: 618, status: "working" });
    if (!parsed.ok) throw new Error("expected valid parse");

    const rpc = vi.fn();
    const db = { rpc } as never;

    rpc.mockResolvedValueOnce({ data: { posted: true }, error: null });
    expect(await postRequestUpdate(db, parsed.value)).toEqual({
      status: "posted",
      messageId: parsed.value.messageId,
    });
    expect(rpc).toHaveBeenCalledWith("post_chat_request_update", {
      p_id: parsed.value.messageId,
      p_reply_to: PARENT,
      p_body: "#618 is being worked on.",
    });

    rpc.mockResolvedValueOnce({ data: { posted: false }, error: null });
    expect(await postRequestUpdate(db, parsed.value)).toEqual({
      status: "duplicate",
      messageId: parsed.value.messageId,
    });

    rpc.mockResolvedValueOnce({ data: null, error: { message: "request_update_parent_not_found" } });
    expect(await postRequestUpdate(db, parsed.value)).toEqual({
      status: "failed",
      messageId: parsed.value.messageId,
      error: "parent_not_found",
    });

    rpc.mockResolvedValueOnce({ data: null, error: { message: "request_update_id_taken" } });
    expect(await postRequestUpdate(db, parsed.value)).toEqual({
      status: "failed",
      messageId: parsed.value.messageId,
      error: "id_taken",
    });

    rpc.mockResolvedValueOnce({ data: null, error: { message: "invalid_request_update" } });
    expect(await postRequestUpdate(db, parsed.value)).toEqual({
      status: "failed",
      messageId: parsed.value.messageId,
      error: "invalid",
    });

    rpc.mockResolvedValueOnce({ data: null, error: { message: "longboard_chat_paused" } });
    expect(await postRequestUpdate(db, parsed.value)).toEqual({
      status: "failed",
      messageId: parsed.value.messageId,
      error: "post_failed",
    });

    rpc.mockRejectedValueOnce(new Error("network down"));
    expect(await postRequestUpdate(db, parsed.value)).toEqual({
      status: "failed",
      messageId: parsed.value.messageId,
      error: "post_failed",
    });
  });
});

describe("bot name reservation", () => {
  it("reserves Request Updates against member impersonation", () => {
    expect(isReservedChatName("Request Updates")).toBe(true);
    expect(isReservedChatName("  request   UPDATES ")).toBe(true);
  });
});
