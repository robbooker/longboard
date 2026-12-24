// Live DMs over Ably (lib/chatRealtimeDm.ts): who may subscribe to what, what a signal carries,
// which DM changes publish one and to whom, and how a window reads on a signal.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  publish: vi.fn(),
  tokenRequest: vi.fn(),
  auth: vi.fn(),
  admin: vi.fn(),
  rpc: vi.fn(),
  pending: [] as Promise<unknown>[],
}));
vi.mock("@ably/pubsub-server", () => ({
  createHttpClient: () => ({
    channels: { get: (name: string) => ({ publish: (event: string, data: unknown) => m.publish(name, event, data) }) },
    auth: { createTokenRequest: m.tokenRequest },
  }),
}));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: m.auth }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: m.admin, requestOriginAllowed: () => true }));
// after() runs its work at once here, and the test waits for it.
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (work: () => Promise<unknown>) => void m.pending.push(work()),
}));
vi.mock("@/lib/chatPush", () => ({ processChatPushJobs: async () => undefined }));
vi.mock("@/lib/chatMembershipProjection", () => ({ withMessageMemberships: async (_db: unknown, rows: unknown[]) => rows }));

import {
  CHAT_DM_CHANGES,
  CHAT_DM_SIGNAL_EVENT,
  chatDmAudience,
  chatDmSignal,
  chatDmSignalChannel,
  chatDmSignalChannelOf,
  isChatDmSignalChannel,
  parseChatDmSignal,
} from "@/lib/chatRealtimeDm";
import { dmSignalRecipients, publishDmChangeAfterResponse, publishDmSignal } from "@/lib/chatRealtimeDmPublish";
import { chatDmSignalMember, chatRealtimeExpectation, chatRealtimeRights } from "@/lib/chatRealtimeGrant";
import { chatRealtimeTokenMatches } from "@/lib/chatRealtimeToken";
import { chatRealtimeCapability, chatTypingDmChannel } from "@/lib/chatTyping";
import { chatRoomFromChannel } from "@/lib/chatRealtimeChannels";
import { chatPostgresWanted, ChatPostgresWatch, type ChatPostgresChannel } from "@/lib/chatPostgresWatch";
import { ChatUpdateCoordinator } from "@/lib/chatUpdateCoordinator";
import { GET as tokenRoute } from "@/app/api/chat/realtime-token/route";
import { POST as inboxPost } from "@/app/api/chat/inbox/route";
import { POST as reactionsPost } from "@/app/api/chat/message-reactions/route";
import { sendBotDms } from "@/lib/chatBotDm";

const ACCOUNT = "00000000-0000-4000-8000-0000000000a1";
const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";
const CARL = "33333333-3333-4333-8333-333333333333";
const CONVERSATION = "44444444-4444-4444-8444-444444444444";
const MESSAGE = "55555555-5555-4555-8555-555555555555";
const CLIENT = "66666666-6666-4666-8666-666666666666";

const member = (over: Record<string, unknown> = {}) => ({
  ok: true as const,
  user: { id: ACCOUNT, email: "", role: "user" as const },
  access: { longboard: true, boardroom: false, shortscout: false, shortscoutMember: false, admin: false },
  serverSession: false,
  ...over,
});
type Auth = Parameters<typeof chatRealtimeRights>[0];
const dmChannels = (capability: Record<string, unknown>) => Object.keys(capability).filter((name) => name.startsWith("private:chat:room:inbox."));

/** A database where Alice (ACCOUNT) and Bob are the two members of CONVERSATION. */
function database({ actor = ALICE, pair = [ALICE, BOB] as string[] | null, fail = false, status = "accepted", blocked = false as boolean | "unknown" } = {}) {
  return {
    rpc: m.rpc,
    from(table: string) {
      const result = fail
        ? { data: null, error: { message: "down" } }
        : table === "longboard_chat_members"
          ? { data: actor ? { id: actor } : null, error: null }
          : { data: pair ? { requester_id: pair[0], recipient_id: pair[1], status } : null, error: null };
      const chain: Record<string, unknown> = {};
      for (const key of ["select", "eq", "or"]) chain[key] = () => chain;
      chain.maybeSingle = async () => result;
      // Only the blocks read ends in limit().
      chain.limit = async () => (blocked === "unknown" ? { data: null, error: { message: "down" } } : { data: blocked ? [{ blocker_id: BOB }] : [], error: null });
      return chain;
    },
  };
}
const settle = async () => {
  await Promise.all(m.pending.splice(0));
  await Promise.resolve();
};
const told = () => m.publish.mock.calls.map(([channel]) => channel as string).sort();

beforeEach(() => {
  vi.clearAllMocks();
  m.pending.length = 0;
  vi.stubEnv("CHAT_ABLY_API_KEY", "app.key:secret");
  vi.stubEnv("CHAT_ABLY_ROLLOUT", "all");
  m.publish.mockResolvedValue(undefined);
  m.auth.mockResolvedValue(member());
  m.admin.mockReturnValue(database());
  m.rpc.mockResolvedValue({ data: { conversationId: CONVERSATION }, error: null });
  m.tokenRequest.mockImplementation(async (params: unknown) => ({ params }));
});
afterEach(() => vi.unstubAllEnvs());

describe("who may subscribe to DM signals", () => {
  it("a member's token carries exactly one DM signal channel: their own, subscribe-only", () => {
    const { capability } = chatRealtimeRights(member() as Auth, ALICE, [CONVERSATION], ALICE);
    expect(dmChannels(capability)).toEqual([chatDmSignalChannel(ALICE)]);
    expect(capability[chatDmSignalChannel(ALICE)]).toEqual(["subscribe"]);
    // Nobody else's channel, and no pattern anywhere in the token.
    expect(capability[chatDmSignalChannel(BOB)]).toBeUndefined();
    expect(Object.keys(capability).some((name) => name.includes("*"))).toBe(false);
    // The only DM names a browser may publish on are the typing channels it had before.
    for (const [name, ops] of Object.entries(capability))
      if (ops.includes("publish")) expect(name.endsWith(".typing")).toBe(true);
  });

  it("the channel is one exact name inside the chat key's namespace, and is not a room or a typing channel", () => {
    const name = chatDmSignalChannel(ALICE.toUpperCase());
    expect(name).toBe(`private:chat:room:inbox.${ALICE}`);
    expect(name.slice("private:chat:room:".length)).not.toContain(":");
    expect(isChatDmSignalChannel(name)).toBe(true);
    expect(chatRoomFromChannel(name)).toBeNull();
    expect(name).not.toBe(chatTypingDmChannel(ALICE));
    expect(isChatDmSignalChannel("private:chat:room:inbox.*")).toBe(false);
    expect(isChatDmSignalChannel("private:chat:room:inbox.")).toBe(false);
    expect(isChatDmSignalChannel(`private:chat:room:dm.${ALICE}.typing`)).toBe(false);
  });

  it("gives none to a bot account, an agent, any API token, a public-webinar-only guest, or an account with no member", () => {
    const bot = member({ apiToken: true, access: { ...member().access, longboard: false, botRooms: ["developers"] } });
    const agent = member({ apiToken: true, agent: { id: "a", react: true }, access: { ...member().access, botRooms: ["social"] } });
    const apiToken = member({ apiToken: true });
    const guest = member({ access: { longboard: false, boardroom: false, shortscout: false, shortscoutMember: false, admin: false, publicOnly: true } });
    for (const auth of [bot, agent, apiToken]) {
      expect(chatDmSignalMember(auth as Auth, ALICE)).toBeNull();
      expect(dmChannels(chatRealtimeRights(auth as Auth, null, [], ALICE).capability)).toEqual([]);
    }
    // Whatever lib/chatAccess says about a guest decides it; the rule only ever narrows that.
    const guestChannels = dmChannels(chatRealtimeRights(guest as Auth, null, [], ALICE).capability);
    expect(guestChannels.every((name) => name === chatDmSignalChannel(ALICE))).toBe(true);
    for (const missing of [null, undefined, "", "not-a-member-id", "*"])
      expect(chatDmSignalMember(member() as Auth, missing)).toBeNull();
    expect(dmChannels(chatRealtimeCapability({ rooms: ["social"], typing: false, dmSignalMember: "*" }))).toEqual([]);
  });

  it("someone in no conversation with a member, or removed from one, has no name to subscribe to", () => {
    // There is no per-conversation DM signal channel at all: Carl's token names Carl's channel
    // only, whoever he has (or once had) a conversation with.
    const carl = chatRealtimeRights(member() as Auth, CARL, [], CARL).capability;
    expect(dmChannels(carl)).toEqual([chatDmSignalChannel(CARL)]);
    expect(Object.keys(carl).some((name) => name.includes(CONVERSATION) || name.includes(ALICE) || name.includes(BOB))).toBe(false);
  });

  it("the token route signs it from the verified sign-in, and CHAT_DM_LIVE=off removes it", async () => {
    const token = async () => (await (await tokenRoute(new NextRequest("https://chat.test/api/chat/realtime-token?member=" + BOB))).json()).params;
    // Typing has its own tests (and its own switch); with it off the member is still found for DMs.
    vi.stubEnv("CHAT_TYPING", "off");
    let params = await token();
    expect(dmChannels(params.capability)).toEqual([chatDmSignalChannel(ALICE)]);
    expect(params.capability[chatDmSignalChannel(ALICE)]).toEqual(["subscribe"]);
    // What the page expects of a stored token is the same, so a token from before this change is not reused.
    const expected = chatRealtimeExpectation(member() as Auth, ALICE)!;
    expect(expected.capability[chatDmSignalChannel(ALICE)]).toEqual(["subscribe"]);
    const details = { token: "t", issued: 0, expires: 1, clientId: params.clientId, capability: JSON.stringify(params.capability) };
    expect(chatRealtimeTokenMatches(details, expected)).toBe(true);
    const { [chatDmSignalChannel(ALICE)]: _dropped, ...before } = params.capability;
    expect(chatRealtimeTokenMatches({ ...details, capability: JSON.stringify(before) }, expected)).toBe(false);
    // No member row, or the lookup failing: no DM signal channel.
    m.admin.mockReturnValue(database({ actor: "" }));
    expect(dmChannels((await token()).capability)).toEqual([]);
    m.admin.mockReturnValue(database({ fail: true }));
    expect(dmChannels((await token()).capability)).toEqual([]);
    m.admin.mockReturnValue(database());
    m.auth.mockResolvedValue(member({ apiToken: true }));
    expect(dmChannels((await token()).capability)).toEqual([]);
    m.auth.mockResolvedValue(member());
    vi.stubEnv("CHAT_DM_LIVE", "off");
    params = await token();
    expect(dmChannels(params.capability)).toEqual([]);
    expect(dmChannels(chatRealtimeExpectation(member() as Auth, ALICE)!.capability)).toEqual([]);
  });

  it("finds the one DM signal channel in a token, and none in anything else", () => {
    expect(chatDmSignalChannelOf(JSON.stringify({ "private:chat:room:social": ["subscribe"], [chatDmSignalChannel(ALICE)]: ["subscribe"] }))).toBe(chatDmSignalChannel(ALICE));
    expect(chatDmSignalChannelOf(JSON.stringify({ "private:chat:room:social": ["subscribe"] }))).toBeNull();
    expect(chatDmSignalChannelOf(JSON.stringify({ [chatDmSignalChannel(ALICE)]: ["publish"] }))).toBeNull();
    expect(chatDmSignalChannelOf(JSON.stringify({ "private:chat:room:inbox.*": ["subscribe"] }))).toBeNull();
    for (const bad of ["not json", "[]", "", undefined, null]) expect(chatDmSignalChannelOf(bad)).toBeNull();
  });
});

describe("what a DM signal carries", () => {
  it("only the conversation and the kind of change: no text, names, member ids or message ids", async () => {
    for (const change of CHAT_DM_CHANGES) expect(Object.keys(chatDmSignal(CONVERSATION, change)!).sort()).toEqual(["change", "conversationId", "kind"]);
    await publishDmSignal([ALICE, BOB, ALICE], CONVERSATION, "message");
    expect(told()).toEqual([chatDmSignalChannel(ALICE), chatDmSignalChannel(BOB)]);
    for (const [, event, data] of m.publish.mock.calls) {
      expect(event).toBe(CHAT_DM_SIGNAL_EVENT);
      expect(data).toEqual({ kind: "dm", conversationId: CONVERSATION, change: "message" });
    }
  });

  it("refuses anything that is not a conversation id and a known change", () => {
    expect(chatDmSignal("hello there", "message")).toBeNull();
    expect(chatDmSignal(CONVERSATION, "body: secret")).toBeNull();
    expect(parseChatDmSignal({ kind: "dm", conversationId: CONVERSATION, change: "edit", body: "secret", name: "Bob" })).toEqual({ kind: "dm", conversationId: CONVERSATION, change: "edit" });
    for (const bad of [null, "dm", {}, { kind: "message", conversationId: CONVERSATION, change: "edit" }, { kind: "dm", conversationId: "x", change: "edit" }])
      expect(parseChatDmSignal(bad)).toBeNull();
  });

  it("publishes nothing when realtime or live DMs are off, with no valid member, and never throws", async () => {
    vi.stubEnv("CHAT_DM_LIVE", "off");
    await publishDmSignal([ALICE], CONVERSATION, "message");
    vi.stubEnv("CHAT_DM_LIVE", "");
    vi.stubEnv("CHAT_ABLY_ROLLOUT", "off");
    await publishDmSignal([ALICE], CONVERSATION, "message");
    vi.stubEnv("CHAT_ABLY_ROLLOUT", "all");
    await publishDmSignal(["*", "", "inbox"], CONVERSATION, "message");
    await publishDmSignal([ALICE], "not-a-conversation", "message");
    expect(m.publish).not.toHaveBeenCalled();
    m.publish.mockRejectedValueOnce(new Error("ably down"));
    await expect(publishDmSignal([ALICE], CONVERSATION, "message")).resolves.toBeUndefined();
  });
});

describe("who is told of a DM change", () => {
  it("both members for what both may see; only the actor for a read, a decline or a block; nobody for a report", () => {
    for (const action of ["request", "send", "edit", "delete", "reaction", "accept"]) expect(chatDmAudience(action)?.audience).toBe("both");
    for (const action of ["read", "decline", "block", "unblock"]) expect(chatDmAudience(action)?.audience).toBe("actor");
    for (const action of ["report", "settings", "details", "anything"]) expect(chatDmAudience(action)).toBeNull();
  });

  it("reads the two members from the database, and tells nobody if the actor is not one of them", async () => {
    expect(await dmSignalRecipients(database() as never, ACCOUNT, CONVERSATION, "both")).toEqual([ALICE, BOB]);
    expect(await dmSignalRecipients(database() as never, ACCOUNT, CONVERSATION, "actor")).toEqual([ALICE]);
    // Carl is in no conversation with Alice and Bob: acting "as" their conversation tells nobody.
    expect(await dmSignalRecipients(database({ actor: CARL }) as never, ACCOUNT, CONVERSATION, "both")).toEqual([]);
    expect(await dmSignalRecipients(database({ pair: null }) as never, ACCOUNT, CONVERSATION, "both")).toEqual([]);
    expect(await dmSignalRecipients(database({ actor: "" }) as never, ACCOUNT, CONVERSATION, "actor")).toEqual([]);
    expect(await dmSignalRecipients(database({ fail: true }) as never, ACCOUNT, CONVERSATION, "both")).toEqual([]);
  });

  it("a blocked member, or one whose request was declined, is told nothing from the very next change", async () => {
    // No token has to expire first: the server stops publishing to them.
    expect(await dmSignalRecipients(database({ blocked: true }) as never, ACCOUNT, CONVERSATION, "both")).toEqual([ALICE]);
    expect(await dmSignalRecipients(database({ blocked: "unknown" }) as never, ACCOUNT, CONVERSATION, "both")).toEqual([ALICE]);
    expect(await dmSignalRecipients(database({ status: "declined" }) as never, ACCOUNT, CONVERSATION, "both")).toEqual([ALICE]);
    m.admin.mockReturnValue(database({ blocked: true }));
    publishDmChangeAfterResponse(database({ blocked: true }) as never, ACCOUNT, CONVERSATION, "delete");
    await settle();
    expect(told()).toEqual([chatDmSignalChannel(ALICE)]);
  });

  it("never reaches a member outside the conversation", async () => {
    for (const action of ["request", "send", "edit", "delete", "reaction", "accept", "decline", "block", "unblock", "read", "report"]) {
      publishDmChangeAfterResponse(database() as never, ACCOUNT, CONVERSATION, action);
      await settle();
    }
    expect(new Set(told())).toEqual(new Set([chatDmSignalChannel(ALICE), chatDmSignalChannel(BOB)]));
    expect(told()).not.toContain(chatDmSignalChannel(CARL));
  });
});

describe("each DM change publishes a signal", () => {
  const inbox = (body: Record<string, unknown>) =>
    inboxPost(new NextRequest("https://longboard.test/api/chat/inbox", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  const everyone = [chatDmSignalChannel(ALICE), chatDmSignalChannel(BOB)];
  const cases: Array<[string, Record<string, unknown>, string, string[]]> = [
    ["send", { action: "send", target: CONVERSATION, body: "Hi", clientId: CLIENT }, "message", everyone],
    ["request", { action: "request", target: BOB, body: "Hi", clientId: CLIENT }, "message", everyone],
    ["edit", { action: "edit", target: CONVERSATION, messageId: MESSAGE, expectedRevision: 1, body: "Hi!" }, "edit", everyone],
    ["delete", { action: "delete", target: CONVERSATION, messageId: MESSAGE, expectedRevision: 1 }, "delete", everyone],
    ["accept", { action: "accept", target: CONVERSATION }, "conversation", everyone],
    ["decline", { action: "decline", target: CONVERSATION }, "conversation", [chatDmSignalChannel(ALICE)]],
    ["block", { action: "block", target: CONVERSATION }, "conversation", [chatDmSignalChannel(ALICE)]],
    ["unblock", { action: "unblock", target: CONVERSATION }, "conversation", [chatDmSignalChannel(ALICE)]],
    ["read", { action: "read", target: CONVERSATION, clientId: MESSAGE }, "read", [chatDmSignalChannel(ALICE)]],
  ];
  it.each(cases)("%s", async (_name, body, change, channels) => {
    expect((await inbox(body)).status).toBe(200);
    await settle();
    expect(told()).toEqual(channels);
    for (const [, , data] of m.publish.mock.calls) expect(data).toEqual({ kind: "dm", conversationId: CONVERSATION, change });
    // The text that was sent or edited is nowhere in what was published.
    expect(JSON.stringify(m.publish.mock.calls)).not.toContain("Hi");
  });

  it("a report or a settings change publishes nothing, and neither does a change the database refused", async () => {
    expect((await inbox({ action: "report", target: CONVERSATION, body: "Spam" })).status).toBe(200);
    expect((await inbox({ action: "settings", value: true })).status).toBe(200);
    m.rpc.mockResolvedValue({ data: null, error: { message: "conversation_unavailable" } });
    for (const body of [cases[0][1], cases[2][1], cases[4][1]]) expect((await inbox(body)).status).toBeGreaterThanOrEqual(400);
    m.auth.mockResolvedValue({ ok: false, status: 401, error: "unauthenticated" });
    expect((await inbox(cases[0][1])).status).toBe(401);
    await settle();
    expect(m.publish).not.toHaveBeenCalled();
  });

  it("a reaction in a DM tells both members, with no emoji and no message id; reading reactions tells nobody", async () => {
    const react = (body: Record<string, unknown>) =>
      reactionsPost(new NextRequest("https://longboard.test/api/chat/message-reactions", { method: "POST", body: JSON.stringify({ kind: "dm", conversationId: CONVERSATION, ...body }) }));
    m.rpc.mockResolvedValue({ data: { [MESSAGE]: [] }, error: null });
    expect((await react({ action: "read", messageIds: [MESSAGE] })).status).toBe(200);
    await settle();
    expect(m.publish).not.toHaveBeenCalled();
    expect((await react({ action: "set", messageId: MESSAGE, emoji: "heart", active: true })).status).toBe(200);
    await settle();
    expect(told()).toEqual(everyone);
    for (const [, , data] of m.publish.mock.calls) expect(data).toEqual({ kind: "dm", conversationId: CONVERSATION, change: "reaction" });
    expect(JSON.stringify(m.publish.mock.calls)).not.toMatch(/heart|5555/);
    m.publish.mockClear();
    m.rpc.mockResolvedValue({ data: null, error: { message: "conversation_unavailable" } });
    expect((await react({ action: "set", messageId: MESSAGE, emoji: "heart", active: true })).status).toBe(403);
    await settle();
    expect(m.publish).not.toHaveBeenCalled();
  });

  it("a Booker Bot DM tells the member it was sent to, and nobody when it was blocked or a repeat", async () => {
    const db = { rpc: vi.fn() };
    db.rpc
      .mockResolvedValueOnce({ data: { status: "sent", conversationId: CONVERSATION, message: { id: MESSAGE } }, error: null })
      .mockResolvedValueOnce({ data: { status: "blocked", conversationId: CONVERSATION }, error: null })
      .mockResolvedValueOnce({ data: { status: "duplicate", conversationId: CONVERSATION, message: { id: MESSAGE } }, error: null });
    await sendBotDms(db as never, CARL, { recipients: [ALICE, BOB, CARL], body: "Reminder text", clientId: CLIENT });
    expect(told()).toEqual([chatDmSignalChannel(ALICE)]);
    expect(m.publish.mock.calls[0][2]).toEqual({ kind: "dm", conversationId: CONVERSATION, change: "message" });
  });
});

describe("a window on DM signals", () => {
  let active = true;
  const coordinators: ChatUpdateCoordinator[] = [];
  const setup = () => {
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const paths = JSON.parse(init!.body as string).paths as string[];
      return Response.json({ results: paths.map((path) => ({ path, status: 200, data: {} })) });
    });
    const c = new ChatUpdateCoordinator({ fetch: transport as unknown as typeof fetch, active: () => active, now: () => Date.now() });
    coordinators.push(c);
    c.start();
    return { c, transport };
  };
  const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    active = true;
  });
  afterEach(() => {
    coordinators.forEach((c) => c.stop());
    coordinators.length = 0;
    vi.useRealTimers();
  });

  it("a burst of signals makes one read of the DM list, the open DM, its reactions and the bell", async () => {
    const { c, transport } = setup();
    const list = vi.fn(() => c.read("/api/chat/inbox")),
      thread = vi.fn(() => c.read(`/api/chat/inbox?conversation=${CONVERSATION}`)),
      reactions = vi.fn(async () => undefined),
      bell = vi.fn(() => c.read("/api/chat/activity")),
      room = vi.fn(async () => undefined);
    c.watch(list, ["inbox"], false, 10000, 60000, "direct");
    c.watch(thread, ["inbox"], false, 10000, 60000, "direct");
    c.watch(reactions, ["inbox"], false, 5000, 30000, "directSignals");
    c.watch(bell, ["activity"], false, 10000, 30000);
    c.watch(room, ["room"], false, 10000, 60000);
    c.setHealthy(true);
    c.setDirectLive(true, true);
    await advance(50);
    for (const reader of [list, thread, reactions, bell, room]) reader.mockClear();
    transport.mockClear();
    for (let i = 0; i < 25; i++) c.directSignal();
    await advance(400);
    for (const reader of [list, thread, reactions, bell]) expect(reader).toHaveBeenCalledTimes(1);
    expect(list.mock.calls[0]).toEqual(["signal:activity+inbox"]);
    // Room readers are left alone, and the DM reads travel in one request.
    expect(room).not.toHaveBeenCalled();
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("a signal during a slow read makes exactly one more read, not one per signal", async () => {
    const { c, transport } = setup();
    let release!: (response: Response) => void;
    c.watch(() => c.read("/api/chat/inbox"), ["inbox"], false, 10000, 60000, "direct");
    await advance(50);
    transport.mockClear();
    transport.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    c.directSignal();
    await advance(200);
    for (let i = 0; i < 10; i++) c.directSignal();
    await advance(500);
    expect(transport).toHaveBeenCalledTimes(1);
    release(Response.json({ results: [{ path: "/api/chat/inbox", status: 200, data: {} }] }));
    await advance(200);
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it("a hidden tab reads nothing on a signal", async () => {
    const { c } = setup();
    const list = vi.fn(async () => undefined);
    c.watch(list, ["inbox"], false, 10000, 60000, "direct");
    await advance(50);
    list.mockClear();
    active = false;
    c.directSignal();
    await advance(5000);
    expect(list).not.toHaveBeenCalled();
  });

  it("polls at today's pace until the signals are live, relaxes while they are, and speeds up again when they drop", async () => {
    const { c } = setup();
    const list = vi.fn(async () => undefined),
      reactions = vi.fn(async () => undefined);
    c.watch(list, ["inbox"], false, 10000, 60000, "direct");
    c.watch(reactions, ["inbox"], false, 5000, 30000, "directSignals");
    // A ShortScout sign-in with Ably up for rooms but no DM signals yet: 10 s and 5 s, as before.
    c.setHealthy(true);
    await advance(50);
    list.mockClear();
    reactions.mockClear();
    await advance(60000);
    expect(list.mock.calls.length).toBeGreaterThanOrEqual(6);
    expect(reactions.mock.calls.length).toBeGreaterThanOrEqual(12);
    // Signals live: one catch-up read each, then the slow safety check (60 s list, 30 s reactions).
    c.setDirectLive(true, true);
    await advance(50);
    expect(list.mock.calls.at(-1)).toEqual(["live"]);
    expect(reactions.mock.calls.at(-1)).toEqual(["live"]);
    list.mockClear();
    reactions.mockClear();
    await advance(60000);
    expect(list.mock.calls.length).toBeLessThanOrEqual(1);
    expect(reactions.mock.calls.length).toBeLessThanOrEqual(2);
    // Only the Postgres channel (Ably down, a Supabase sign-in): the list stays relaxed, but
    // reactions, which that channel never carried, go back to 5 s.
    c.setDirectLive(true, false);
    await advance(50);
    expect(reactions.mock.calls.at(-1)).toEqual(["offline"]);
    list.mockClear();
    reactions.mockClear();
    await advance(60000);
    expect(list.mock.calls.length).toBeLessThanOrEqual(1);
    expect(reactions.mock.calls.length).toBeGreaterThanOrEqual(12);
    // Nothing live: both at today's faster pace.
    c.setDirectLive(false, false);
    await advance(50);
    expect(list.mock.calls.at(-1)).toEqual(["offline"]);
    list.mockClear();
    await advance(60000);
    expect(list.mock.calls.length).toBeGreaterThanOrEqual(6);
  });

  it("watches the DM tables over Postgres only while the Ably DM signals are not live", () => {
    expect(chatPostgresWanted("live", false, "live")).toEqual({ rooms: false, direct: false });
    expect(chatPostgresWanted("live", false, "pending")).toEqual({ rooms: false, direct: false });
    expect(chatPostgresWanted("live", false, "off")).toEqual({ rooms: false, direct: true });
    expect(chatPostgresWanted("down", false, "down")).toEqual({ rooms: true, direct: true });
    expect(chatPostgresWanted("down", true, "down")).toEqual({ rooms: false, direct: false });
    const open: ChatPostgresChannel[] = [];
    const watch = new ChatPostgresWatch({
      hidden: () => false,
      live: () => undefined,
      open: (channel) => {
        open.push(channel);
        return () => void open.splice(open.indexOf(channel), 1);
      },
    });
    watch.start("pending", "pending");
    expect(open).toEqual([]);
    watch.setAbly("live");
    watch.setDirect("live");
    expect(open).toEqual([]);
    watch.setDirect("down");
    expect(open).toEqual(["direct"]);
    watch.setDirect("live");
    expect(open).toEqual([]);
    // A first connection that never comes: after the wait, Postgres takes over for both.
    watch.stop();
    watch.start("pending", "pending");
    vi.advanceTimersByTime(10_000);
    expect([...open].sort()).toEqual(["direct", "rooms"]);
    watch.stop();
  });
});
