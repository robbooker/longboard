import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ admin: vi.fn(), rpc: vi.fn(), member: vi.fn(), apps: vi.fn() }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: mock.admin }));
vi.mock("@/lib/chatMemberRequest", () => ({ chatMemberForRequest: mock.member }));
vi.mock("@/lib/chatApps.server", () => ({ chatAppsFor: mock.apps }));
import { loadSidebarPins, loadSidebarPinsWithin, SIDEBAR_PINS_WAIT_MS } from "@/lib/chatPinsServer";

const auth = { ok: true, user: { id: "account-1" }, access: {} } as never;
const conversationId = "12345678-1234-4234-8234-123456789abc";

beforeEach(() => {
  vi.clearAllMocks();
  mock.admin.mockReturnValue({ rpc: mock.rpc });
  mock.member.mockResolvedValue({ id: "member-1" });
  mock.apps.mockResolvedValue([]);
  mock.rpc.mockResolvedValue({ data: [{ kind: "room", room: "main" }], error: null });
});

describe("the first chat page's own copy of the pins (loadSidebarPins)", () => {
  it("reads only the signed-in member's pins, labelled as the route labels them", async () => {
    mock.rpc.mockResolvedValue({ data: [{ kind: "room", room: "social", label: "forged" }, { kind: "dm", conversationId, label: "Bob", email: "no" }, { kind: "room", room: "nowhere" }], error: null });
    expect(await loadSidebarPins(auth)).toEqual({
      memberId: "member-1",
      pins: [{ kind: "room", room: "social", label: expect.not.stringContaining("forged") }, { kind: "dm", conversationId, label: "Bob" }],
    });
    expect(mock.rpc).toHaveBeenCalledWith("chat_pins", { p_user_id: "account-1", p_action: "get", p_room: null, p_conversation: null });
    expect(mock.apps).not.toHaveBeenCalled();
  });
  it("leaves out a pinned app the member cannot open now", async () => {
    mock.rpc.mockResolvedValue({ data: [{ kind: "page", page: "trading-desk" }, { kind: "page", page: "gainers-table" }], error: null });
    expect((await loadSidebarPins(auth))?.pins.map((pin) => pin.kind === "page" && pin.page)).toEqual(["gainers-table"]);
    mock.apps.mockResolvedValue(["trading-desk"]);
    expect((await loadSidebarPins(auth))?.pins).toHaveLength(2);
  });
  it("gives nothing, and never throws, whenever the route would refuse or fail", async () => {
    expect(await loadSidebarPins({ ok: false, status: 401, error: "unauthenticated" } as never)).toBeNull();
    expect(mock.rpc).not.toHaveBeenCalled();
    mock.member.mockResolvedValueOnce(null);
    expect(await loadSidebarPins(auth)).toBeNull();
    mock.admin.mockReturnValueOnce(null);
    expect(await loadSidebarPins(auth)).toBeNull();
    mock.rpc.mockResolvedValueOnce({ data: null, error: { message: "down" } });
    expect(await loadSidebarPins(auth)).toBeNull();
    mock.rpc.mockRejectedValueOnce(new Error("down"));
    expect(await loadSidebarPins(auth)).toBeNull();
  });
});

describe("the first chat page never waits long for its pins (loadSidebarPinsWithin)", () => {
  it("draws without them after the limit, and at once when they answer or fail", async () => {
    vi.useFakeTimers();
    try {
      let answer: unknown = "waiting";
      void loadSidebarPinsWithin(auth, SIDEBAR_PINS_WAIT_MS, () => new Promise(() => {})).then((value) => (answer = value));
      await vi.advanceTimersByTimeAsync(SIDEBAR_PINS_WAIT_MS - 1);
      expect(answer).toBe("waiting");
      await vi.advanceTimersByTimeAsync(1);
      expect(answer).toBeNull();
      const pins = { memberId: "member-1", pins: [] };
      expect(await loadSidebarPinsWithin(auth, SIDEBAR_PINS_WAIT_MS, async () => pins)).toEqual(pins);
      expect(await loadSidebarPinsWithin(auth, SIDEBAR_PINS_WAIT_MS, async () => { throw new Error("down"); })).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
