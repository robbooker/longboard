import { afterEach, describe, expect, it, vi } from "vitest";
import {
  helperAllowedFor,
  helperAudience,
  type ChatHelperAudience,
} from "@/lib/chatHelperAudience";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("helperAudience", () => {
  it("returns 'off' whenever CHAT_HELPER is not 'on'", () => {
    expect(helperAudience({})).toBe("off");
    expect(helperAudience({ CHAT_HELPER: undefined })).toBe("off");
    expect(helperAudience({ CHAT_HELPER: "" })).toBe("off");
    expect(helperAudience({ CHAT_HELPER: "off" })).toBe("off");
    expect(helperAudience({ CHAT_HELPER: "ON" })).toBe("off");
    expect(helperAudience({ CHAT_HELPER: "true" })).toBe("off");
    expect(helperAudience({ CHAT_HELPER: "off", CHAT_HELPER_AUDIENCE: "members" })).toBe("off");
    expect(helperAudience({ CHAT_HELPER_AUDIENCE: "members" })).toBe("off");
  });

  it("returns 'admins' when CHAT_HELPER is 'on' and CHAT_HELPER_AUDIENCE is not 'members'", () => {
    expect(helperAudience({ CHAT_HELPER: "on" })).toBe("admins");
    expect(helperAudience({ CHAT_HELPER: "on", CHAT_HELPER_AUDIENCE: undefined })).toBe("admins");
    expect(helperAudience({ CHAT_HELPER: "on", CHAT_HELPER_AUDIENCE: "" })).toBe("admins");
    expect(helperAudience({ CHAT_HELPER: "on", CHAT_HELPER_AUDIENCE: "admins" })).toBe("admins");
    expect(helperAudience({ CHAT_HELPER: "on", CHAT_HELPER_AUDIENCE: "MEMBERS" })).toBe("admins");
    expect(helperAudience({ CHAT_HELPER: "on", CHAT_HELPER_AUDIENCE: "everyone" })).toBe("admins");
  });

  it("returns 'members' when CHAT_HELPER is 'on' and CHAT_HELPER_AUDIENCE is 'members'", () => {
    expect(helperAudience({ CHAT_HELPER: "on", CHAT_HELPER_AUDIENCE: "members" })).toBe("members");
  });

  it("defaults to reading process.env", () => {
    vi.stubEnv("CHAT_HELPER", "on");
    vi.stubEnv("CHAT_HELPER_AUDIENCE", "members");
    expect(helperAudience()).toBe("members");

    vi.stubEnv("CHAT_HELPER_AUDIENCE", "");
    expect(helperAudience()).toBe("admins");

    vi.stubEnv("CHAT_HELPER", "off");
    expect(helperAudience()).toBe("off");
  });
});

describe("helperAllowedFor", () => {
  const adminViewer = { isAdmin: true };
  const memberViewer = { isAdmin: false };

  it("returns false for everyone when audience is 'off'", () => {
    expect(helperAllowedFor("off", adminViewer)).toBe(false);
    expect(helperAllowedFor("off", memberViewer)).toBe(false);
    expect(helperAllowedFor("off", { isAdmin: true, apiToken: true })).toBe(false);
    expect(helperAllowedFor("off", { isAdmin: true, agent: { id: "agent-1" } })).toBe(false);
    expect(helperAllowedFor("off", { isAdmin: true, botRooms: ["main"] })).toBe(false);
  });

  it("allows only browser-signed-in admins when audience is 'admins'", () => {
    expect(helperAllowedFor("admins", adminViewer)).toBe(true);
    expect(helperAllowedFor("admins", memberViewer)).toBe(false);
    expect(helperAllowedFor("admins", { isAdmin: true, apiToken: true })).toBe(false);
    expect(helperAllowedFor("admins", { isAdmin: true, agent: { id: "agent-1" } })).toBe(false);
    expect(helperAllowedFor("admins", { isAdmin: true, botRooms: ["main"] })).toBe(false);
    expect(helperAllowedFor("admins", { isAdmin: true, botRooms: [] })).toBe(false);
  });

  it("allows any browser-signed-in member when audience is 'members', except tokens, agents, and bots", () => {
    expect(helperAllowedFor("members", adminViewer)).toBe(true);
    expect(helperAllowedFor("members", memberViewer)).toBe(true);
    expect(helperAllowedFor("members", { isAdmin: false, apiToken: true })).toBe(false);
    expect(helperAllowedFor("members", { isAdmin: true, apiToken: true })).toBe(false);
    expect(helperAllowedFor("members", { isAdmin: false, agent: { id: "agent-1" } })).toBe(false);
    expect(helperAllowedFor("members", { isAdmin: true, agent: { id: "agent-1" } })).toBe(false);
    expect(helperAllowedFor("members", { isAdmin: false, botRooms: ["social"] })).toBe(false);
    expect(helperAllowedFor("members", { isAdmin: false, botRooms: [] })).toBe(false);
  });

  it("fails closed for any unexpected audience value", () => {
    expect(helperAllowedFor("unknown" as ChatHelperAudience, adminViewer)).toBe(false);
  });
});
