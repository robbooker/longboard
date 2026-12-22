import { describe, expect, it } from "vitest";
import { tvConfirmAddressScript } from "@/lib/tv/confirmAddress";
import { TV_CONFIRM_TOKEN_KEY, forgetTvConfirmToken } from "@/lib/tv/confirmToken";

const TOKEN = "c".repeat(43);

/** Runs the page's script against a stand-in browser and says what it did. */
function run(state: "ready" | "invalid", href: string, kept: Record<string, string> = {}, storageBlocked = false) {
  const store = new Map(Object.entries(kept));
  const world = {
    address: href,
    replaced: null as string | null,
    hidden: false,
    store,
  };
  const blocked = () => {
    throw new Error("storage is blocked");
  };
  const sessionStorage = storageBlocked
    ? { getItem: blocked, setItem: blocked, removeItem: blocked }
    : {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      };
  const location = {
    get href() {
      return world.address;
    },
    replace: (to: string) => {
      world.replaced = to;
    },
  };
  const history = {
    state: { kept: true },
    replaceState: (_state: unknown, _title: string, to: string) => {
      world.address = new URL(to, world.address).href;
    },
  };
  const style = {
    set visibility(value: string) {
      world.hidden = value === "hidden";
    },
  };
  new Function("location", "history", "sessionStorage", "document", "URL", tvConfirmAddressScript(state))(
    location,
    history,
    sessionStorage,
    { documentElement: { style } },
    URL,
  );
  return world;
}

describe("TV confirm page: the token stays out of the page address", () => {
  it("takes a good token out of the address and keeps it for this tab", () => {
    for (const base of ["https://tv.robbooker.com/confirm", "https://chat.robbooker.com/tv/confirm"]) {
      const world = run("ready", `${base}?t=${TOKEN}`);
      expect(world.address).toBe(base);
      expect(world.store.get(TV_CONFIRM_TOKEN_KEY)).toBe(TOKEN);
      expect(world.replaced).toBeNull();
    }
  });

  it("leaves the rest of the address as it was", () => {
    const world = run("ready", `https://tv.robbooker.com/confirm?utm_source=mail&t=${TOKEN}#top`);
    expect(world.address).toBe("https://tv.robbooker.com/confirm?utm_source=mail#top");
  });

  it("still cleans the address when the browser blocks storage", () => {
    const world = run("ready", `https://tv.robbooker.com/confirm?t=${TOKEN}`, {}, true);
    expect(world.address).toBe("https://tv.robbooker.com/confirm");
  });

  it("on a reload of the cleaned address, goes back to the link once, out of sight", () => {
    const world = run("invalid", "https://tv.robbooker.com/confirm", { [TV_CONFIRM_TOKEN_KEY]: TOKEN });
    expect(world.replaced).toBe(`/confirm?t=${TOKEN}`);
    expect(world.hidden).toBe(true);
  });

  it("does nothing on the cleaned address when this tab holds no token, or not a well-formed one", () => {
    for (const kept of [null, "short", `${TOKEN}&x=1`]) {
      const world = run("invalid", "https://tv.robbooker.com/confirm", kept === null ? {} : { [TV_CONFIRM_TOKEN_KEY]: kept });
      expect(world.replaced).toBeNull();
      expect(world.hidden).toBe(false);
      expect(world.address).toBe("https://tv.robbooker.com/confirm");
    }
    expect(run("invalid", "https://tv.robbooker.com/confirm", {}, true).replaced).toBeNull();
  });

  it("takes a bad token out of the address too, forgets the kept one and never loops", () => {
    for (const query of ["?t=short", `?t=${TOKEN}&t=${TOKEN}`, "?t="]) {
      const world = run("invalid", `https://chat.robbooker.com/tv/confirm${query}`, { [TV_CONFIRM_TOKEN_KEY]: TOKEN });
      expect(world.address).toBe("https://chat.robbooker.com/tv/confirm");
      expect(world.store.has(TV_CONFIRM_TOKEN_KEY)).toBe(false);
      expect(world.replaced).toBeNull();
    }
  });

  it("forgets the kept token after a confirm that worked, and copes with blocked storage", () => {
    const store = new Map([[TV_CONFIRM_TOKEN_KEY, TOKEN], ["other", "kept"]]);
    forgetTvConfirmToken({ removeItem: (key) => void store.delete(key) });
    expect([...store.keys()]).toEqual(["other"]);
    expect(run("invalid", "https://tv.robbooker.com/confirm", Object.fromEntries(store)).replaced).toBeNull();
    forgetTvConfirmToken(null);
    forgetTvConfirmToken({
      removeItem: () => {
        throw new Error("storage is blocked");
      },
    });
  });
});
