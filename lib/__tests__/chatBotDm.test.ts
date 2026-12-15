import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  BOT_DM_MAX_LENGTH,
  botDmBatchId,
  botDmRecipientClientId,
  findBookerBotMemberId,
  parseBotDmRequest,
  sendBotDms,
} from "@/lib/chatBotDm";
import { canReply, type DirectConversation } from "@/lib/chatDirectMessages";

const memberA = "00000000-0000-4000-8000-000000000011";
const memberB = "00000000-0000-4000-8000-000000000012";
const botMember = "00000000-0000-4000-8000-000000000099";
const batchUuid = "11111111-1111-4111-8111-111111111111";

describe("parseBotDmRequest", () => {
  it("parses member IDs, deduplicates them, trims body, and derives a deterministic batch id", () => {
    const parsed = parseBotDmRequest({
      recipients: [memberA.toUpperCase(), memberB, memberA],
      body: "  Webinar sign-ups: 42  ",
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.recipients).toEqual([memberA, memberB]);
    expect(parsed.value.body).toBe("Webinar sign-ups: 42");
    expect(parsed.value.clientId).toBe(botDmBatchId("Webinar sign-ups: 42"));
  });

  it("turns a short label into a stable batch id, different per label", () => {
    const at = (clientId: string) => {
      const parsed = parseBotDmRequest({ recipients: [memberA], body: "Sign-ups: 42", clientId });
      return parsed.ok ? parsed.value.clientId : parsed.error;
    };
    expect(at("signups-2027-01-04T15")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(at("signups-2027-01-04T15")).toBe(at("signups-2027-01-04T15"));
    expect(at("signups-2027-01-04T16")).not.toBe(at("signups-2027-01-04T15"));
    expect(at("signups-2027-01-04T15")).not.toBe(botDmBatchId("Sign-ups: 42"));
  });

  it("uses explicit clientId when provided and derives distinct per-recipient client IDs", () => {
    const parsed = parseBotDmRequest({
      recipients: [memberA, memberB],
      body: "Update",
      clientId: batchUuid,
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.clientId).toBe(batchUuid);
    const idA = botDmRecipientClientId(batchUuid, memberA);
    const idB = botDmRecipientClientId(batchUuid, memberB);
    expect(idA).not.toBe(idB);
    expect(idA).toBe(botDmRecipientClientId(batchUuid, memberA.toUpperCase()));
  });

  it("rejects emails, names, blank bodies, over-limit bodies, and bad IDs", () => {
    expect(parseBotDmRequest({ recipients: ["rob@example.com"], body: "Hi" })).toEqual({
      ok: false,
      error: "invalid_recipient_id",
    });
    expect(parseBotDmRequest({ recipients: ["Bob"], body: "Hi" })).toEqual({
      ok: false,
      error: "invalid_recipient_id",
    });
    expect(parseBotDmRequest({ recipients: [], body: "Hi" })).toEqual({
      ok: false,
      error: "recipients_required",
    });
    expect(parseBotDmRequest({ recipients: [memberA], body: "   " })).toEqual({
      ok: false,
      error: "body_required",
    });
    expect(parseBotDmRequest({ recipients: [memberA], body: "x".repeat(BOT_DM_MAX_LENGTH + 1) })).toEqual({
      ok: false,
      error: "body_too_long",
    });
    expect(parseBotDmRequest({ recipients: [memberA], body: "Hi", clientId: "bad id!" })).toEqual({
      ok: false,
      error: "invalid_client_id",
    });
  });
});

describe("findBookerBotMemberId", () => {
  it("resolves Booker Bot from can_dm bot accounts and active member rows", async () => {
    const db = {
      from: (table: string) => {
        if (table === "chat_bot_accounts") {
          return {
            select: () => ({
              eq: async () => ({ data: [{ account_id: "00000000-0000-4000-8000-0000000000aa" }], error: null }),
            }),
          };
        }
        return {
          select: () => ({
            in: () => ({
              eq: () => ({
                is: () => ({
                  maybeSingle: async () => ({ data: { id: botMember }, error: null }),
                }),
              }),
            }),
          }),
        };
      },
    } as unknown as SupabaseClient;
    expect(await findBookerBotMemberId(db)).toBe(botMember);
  });

  it("returns null when no can_dm bot exists", async () => {
    const db = {
      from: () => ({
        select: () => ({
          eq: async () => ({ data: [], error: null }),
        }),
      }),
    } as unknown as SupabaseClient;
    expect(await findBookerBotMemberId(db)).toBeNull();
  });
});

describe("sendBotDms", () => {
  it("maps sent, duplicate, blocked, not found, and failure outcomes per recipient", async () => {
    const missing = "00000000-0000-4000-8000-000000000013";
    const merged = "00000000-0000-4000-8000-000000000014";
    const blocked = "00000000-0000-4000-8000-000000000015";
    const rpc = vi.fn(async (_fn: string, args: { p_target_member: string }) => {
      if (args.p_target_member === memberA)
        return { data: { status: "sent", sent: true, conversationId: "c1", message: { id: "m1" } }, error: null };
      if (args.p_target_member === memberB)
        return { data: { status: "duplicate", sent: false, conversationId: "c2", message: { id: "m2" } }, error: null };
      if (args.p_target_member === blocked)
        return { data: { status: "blocked", sent: false, conversationId: "c3", message: null }, error: null };
      if (args.p_target_member === missing) return { data: null, error: { message: "target_not_found" } };
      if (args.p_target_member === merged) return { data: null, error: { message: "target_merged" } };
      return { data: null, error: { message: "unexpected internal detail" } };
    });
    const db = { rpc } as unknown as SupabaseClient;
    const results = await sendBotDms(db, botMember, {
      recipients: [memberA, memberB, blocked, missing, merged],
      body: "Hourly webinar sign-ups: 42",
      clientId: batchUuid,
    });
    expect(results.map((r) => [r.recipient, r.status])).toEqual([
      [memberA, "sent"],
      [memberB, "duplicate"],
      [blocked, "blocked"],
      [missing, "not found"],
      [merged, "not found"],
    ]);
    expect(rpc).toHaveBeenCalledTimes(5);
  });
});

describe("canReply for bot conversations", () => {
  it("returns false when otherBot is true and true for accepted non-bot conversations", () => {
    const base: DirectConversation = {
      id: "c1",
      status: "accepted",
      incoming: true,
      otherId: botMember,
      otherName: "Booker Bot",
      otherBot: true,
      blockedByMe: false,
      unavailable: false,
      lastBody: "Hello",
      updatedAt: "2026-12-15T14:00:00.000Z",
      unread: 1,
    };
    expect(canReply(base)).toBe(false);
    expect(canReply({ ...base, otherBot: false })).toBe(true);
    expect(canReply({ ...base, otherBot: false, unavailable: true })).toBe(false);
  });
});
