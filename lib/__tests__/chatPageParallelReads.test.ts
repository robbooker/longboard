import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { shortScoutProfileState } from "@/lib/chatShortScoutProfile";
import type { ChatAuthResult } from "@/lib/chatAuth";
import type { SupabaseClient } from "@supabase/supabase-js";

// Speed: the first chat page starts its ShortScout profile lookup beside the bootstrap instead of
// after it. The page itself needs a signed-in request to run, so its order is read from the source.
const page = readFileSync("app/chat/page.tsx", "utf8");
const at = (text: string) => {
  const index = page.indexOf(text);
  expect(index, text).toBeGreaterThan(-1);
  expect(page.indexOf(text, index + 1), `${text} appears once`).toBe(-1);
  return index;
};

describe("the first chat page reads in parallel", () => {
  it("starts the ShortScout profile lookup before waiting for the bootstrap, and uses it after", () => {
    const started = at("const shortScoutProfileRead = shortScoutProfileState(createChatAdminClient(), auth);");
    const bootstrap = at("bootstrap = await loadChatBootstrap(auth, room, early);");
    const used = at("const shortScoutProfile = await shortScoutProfileRead;");
    expect(started).toBeLessThan(bootstrap);
    expect(bootstrap).toBeLessThan(used);
    // Only one lookup is ever made, and nothing awaits it before the bootstrap.
    expect(page.match(/shortScoutProfileState\(/g)).toHaveLength(1);
    expect(page.slice(started, bootstrap)).not.toMatch(/await\s+shortScoutProfileRead/);
  });
  it("a failed bootstrap still answers its own page: the lookup started early is never left unhandled", () => {
    const started = at("const shortScoutProfileRead = shortScoutProfileState(createChatAdminClient(), auth);");
    const guarded = at("shortScoutProfileRead.catch(() => undefined);");
    const bootstrap = at("bootstrap = await loadChatBootstrap(auth, room, early);");
    expect(started).toBeLessThan(guarded);
    expect(guarded).toBeLessThan(bootstrap);
    // The bootstrap's failure page comes before the lookup is awaited.
    expect(at("<h1>Chat temporarily unavailable</h1>")).toBeLessThan(at("const shortScoutProfile = await shortScoutProfileRead;"));
  });
  it("the page still passes the same two answers on", () => {
    at('hasSeparateShortScoutProfile={shortScoutProfile === "separate"}');
    at('shortScoutProfilesMerged={shortScoutProfile === "merged"}');
  });
  it("the lookup depends on the sign-in alone (nothing the bootstrap loads), and never rejects", async () => {
    const linked = { ok: true, hasSeparateShortScoutProfile: true, shortScoutSourceAccountId: "source", user: { id: "me" } } as unknown as ChatAuthResult;
    const db = (result: unknown) => {
      const query = { select: () => query, eq: () => query, maybeSingle: () => (result instanceof Error ? Promise.reject(result) : Promise.resolve(result)) };
      return { from: () => query } as unknown as SupabaseClient;
    };
    expect(shortScoutProfileState).toHaveLength(2); // (admin client, auth): no bootstrap argument
    expect(await shortScoutProfileState(db({ data: { id: "x" }, error: null }), linked)).toBe("separate");
    expect(await shortScoutProfileState(db({ data: null, error: null }), linked)).toBe("merged");
    expect(await shortScoutProfileState(db({ data: null, error: { message: "down" } }), linked)).toBe("separate");
    expect(await shortScoutProfileState(db(new Error("network")), linked)).toBe("separate");
    expect(await shortScoutProfileState(null, linked)).toBe("separate");
    expect(await shortScoutProfileState(db({ data: null, error: null }), { ok: false } as unknown as ChatAuthResult)).toBeNull();
  });
});
