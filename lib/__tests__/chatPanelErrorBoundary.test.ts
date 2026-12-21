// Crash containment: the shared panel boundary (components/chat/PanelErrorBoundary.tsx). The unit
// tests drive the class the way React does (getDerivedStateFromError, componentDidCatch, render);
// scripts/tests/chat-crash-guards-browser.mjs covers it in a real browser.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import PanelErrorBoundary, { type PanelErrorBoundaryProps } from "@/components/chat/PanelErrorBoundary";
import { DESK_FALLBACK, OTHER_PANES_RELOAD_NOTE, PANEL_FAULT_EVENT, isChunkLoadError, panelFaultMatches, reportPanelError } from "@/lib/chatPanelErrors";

type Driven = PanelErrorBoundary & { html: () => string; fail: (error: unknown) => void };

function boundary(props: Partial<PanelErrorBoundaryProps> = {}): Driven {
  const full = { name: "Trading Desk", children: createElement("p", null, "ticket"), ...props } as PanelErrorBoundaryProps;
  const b = new PanelErrorBoundary(full) as Driven;
  b.setState = ((update: unknown) => {
    const next = typeof update === "function" ? (update as (s: typeof b.state) => Partial<typeof b.state>)(b.state) : update;
    b.state = { ...b.state, ...(next as object) };
  }) as typeof b.setState;
  b.html = () => renderToStaticMarkup(b.render() as ReactElement);
  b.fail = (error) => {
    b.setState(PanelErrorBoundary.getDerivedStateFromError(error) as typeof b.state);
    b.componentDidCatch(error, { componentStack: "\n    at Panel" });
  };
  return b;
}

/** Every element type in a rendered tree, to look for the test-only probe. */
function typeNames(node: ReactNode): string[] {
  if (Array.isArray(node)) return node.flatMap(typeNames);
  if (!isValidElement(node)) return [];
  const type = node.type as { name?: string } | string;
  const name = typeof type === "string" ? type : (type.name ?? "");
  return [name, ...typeNames((node.props as { children?: ReactNode }).children)];
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("PanelErrorBoundary", () => {
  it("adds nothing around its children while nothing throws", () => {
    expect(renderToStaticMarkup(createElement(PanelErrorBoundary, { name: "Trading Desk" } as PanelErrorBoundaryProps, createElement("p", null, "ticket")))).toBe("<p>ticket</p>");
  });

  it("catches a crash and shows the fallback in place, reported once with the panel's name", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const timers = vi.spyOn(globalThis, "setTimeout");
    const onError = vi.fn();
    const b = boundary({ name: "DM inbox", detail: "abc", onError });
    const error = new Error("boom");
    b.fail(error);
    const html = b.html();
    expect(html).toContain("This panel had a problem.");
    expect(html).toContain("Try again");
    expect(html).toContain('data-panel-error="DM inbox"');
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("ticket");
    expect(html).not.toContain("Reload");
    expect(html).not.toContain("\u2014");
    // React hands the same error to the boundary again in development: still one report.
    b.componentDidCatch(error, { componentStack: "" });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toBe("[chat-panel-error] DM inbox (abc)");
    expect(log.mock.calls[0][1]).toBe(error);
    expect(onError).toHaveBeenCalledTimes(1);
    // The fallback starts nothing by itself.
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(timers).not.toHaveBeenCalled();
  });

  it("Try again mounts the children afresh, and a second crash shows the fallback again (no loop)", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const b = boundary();
    b.fail(new Error("first"));
    expect(b.state.failed).toBe(true);
    b.retry();
    expect(b.state).toMatchObject({ failed: false, error: null, attempt: 1 });
    expect((b.render() as ReactElement).key).toBe("1");
    expect(b.html()).toBe("<p>ticket</p>");
    b.fail(new Error("second"));
    expect(b.html()).toContain("Try again");
    expect(b.state.attempt).toBe(1);
    expect(log).toHaveBeenCalledTimes(2);
  });

  it("offers Reload, not Try again, when the panel's code could not be downloaded", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const b = boundary({ label: "Booker Bot" });
    b.fail(Object.assign(new Error("Loading chunk 4821 failed."), { name: "ChunkLoadError" }));
    const html = b.html();
    expect(html).toContain("Booker Bot could not load.");
    expect(html).toContain("data-panel-error-reload");
    expect(html).toContain(">Reload the page</button>");
    // Only Quad and Six say what a reload costs.
    expect(html).not.toContain(OTHER_PANES_RELOAD_NOTE);
    expect(html).toContain('data-panel-error-kind="load"');
    expect(html).not.toContain("Try again");
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });
    b.reload();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("says what a reload costs where there are other panes, and only beside Reload", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const pane = boundary({ name: "Quad pane 2", reloadNote: OTHER_PANES_RELOAD_NOTE });
    pane.fail(new Error("Loading chunk 77 failed."));
    expect(pane.html()).toContain("Reloading clears anything typed in your other panes.");
    const crashed = boundary({ name: "Quad pane 2", reloadNote: OTHER_PANES_RELOAD_NOTE });
    crashed.fail(new Error("boom"));
    expect(crashed.html()).not.toContain(OTHER_PANES_RELOAD_NOTE);
  });

  it("the Trading Desk's fallback never reads as 'the order failed, send it again'", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const desk = boundary({ name: "Trading Desk", ...DESK_FALLBACK });
    desk.fail(new Error("boom"));
    const html = desk.html();
    expect(html).toContain("The Trading Desk had a problem.");
    expect(html).toContain("If you just placed an order or accepted a locate, it may have gone through. Check your open orders before placing it again.");
    expect(html).toContain(">Reopen the desk</button>");
    expect(html).not.toContain("Try again");
    // The same warning when the desk's code could not be downloaded.
    const missing = boundary({ name: "Trading Desk", ...DESK_FALLBACK });
    missing.fail(Object.assign(new Error("x"), { name: "ChunkLoadError" }));
    expect(missing.html()).toContain("The Trading Desk could not load.");
    expect(missing.html()).toContain("it may have gone through");
    // No fallback anywhere claims that nothing was sent.
    for (const file of ["../../components/chat/PanelErrorBoundary.tsx", "../chatPanelErrors.ts", "../../app/chat/error.tsx", "../../app/global-error.tsx"]) {
      const text = readFileSync(new URL(file, import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "");
      expect(text).not.toMatch(/nothing was sent|nothing was (sent or )?changed|was not sent/i);
    }
    expect(readFileSync(new URL("../../app/chat/error.tsx", import.meta.url), "utf8")).toContain("check your open orders in TradeZero before doing it again");
  });

  it("a reporting or onError failure never escapes the boundary", () => {
    vi.spyOn(console, "error").mockImplementation(() => {
      throw new Error("console is broken");
    });
    const b = boundary({ onError: () => { throw new Error("handler is broken"); } });
    expect(() => b.fail(new Error("boom"))).not.toThrow();
    expect(b.html()).toContain("This panel had a problem.");
  });

  it("Close hides a floating fallback and tells the owner; a changed resetKey mounts the children again", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onDismiss = vi.fn();
    const b = boundary({ variant: "floating", onDismiss, resetKey: true, fallbackContent: createElement("em", null, "plain text") });
    b.fail(new Error("boom"));
    expect(b.html()).toContain("<em>plain text</em>");
    expect(b.html()).toContain("data-panel-error-close");
    b.hide();
    expect(b.render()).toBeNull();
    expect(onDismiss).toHaveBeenCalledTimes(1);
    b.componentDidUpdate({ ...b.props, resetKey: false }, { ...b.state });
    expect(b.state).toMatchObject({ failed: false, hidden: false, attempt: 1 });
  });

  it("Booker Bot crashing in the very render that opens it is caught once and reported once (no retry by itself)", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const onError = vi.fn();
    // Closed and fine; then opened (resetKey false -> true) and its children throw in that render.
    const b = boundary({ name: "Booker Bot", label: "Booker Bot", variant: "floating", resetKey: true, onError });
    const before = { ...b.state };
    const error = new Error("crashed while opening");
    b.setState(PanelErrorBoundary.getDerivedStateFromError(error) as typeof b.state);
    // React's order in that commit: componentDidUpdate (previous props and state), then componentDidCatch.
    b.componentDidUpdate({ ...b.props, resetKey: false }, before);
    b.componentDidCatch(error, { componentStack: "" });
    expect(b.state).toMatchObject({ failed: true, attempt: 0 });
    expect(b.html()).toContain("Booker Bot had a problem.");
    expect(log).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    // An update that changes nothing keeps the fallback; closing it later mounts the children again.
    b.componentDidUpdate({ ...b.props }, { ...b.state });
    expect(b.state.failed).toBe(true);
    const failed = { ...b.state };
    (b as { props: PanelErrorBoundaryProps }).props = { ...b.props, resetKey: false };
    b.componentDidUpdate({ ...b.props, resetKey: true }, failed);
    expect(b.state).toMatchObject({ failed: false, attempt: 1 });
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("draws nothing itself when its fallback host is not there yet", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const b = boundary({ fallbackHost: null });
    b.fail(new Error("boom"));
    expect(b.render()).toBeNull();
  });
});

describe("the test-only fault switch", () => {
  const probeIn = (b: Driven) => typeNames(b.render() as ReactElement).includes("PanelFaultProbe");

  it("exists only outside production AND on the test harness's synthetic key", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    expect(probeIn(boundary())).toBe(false);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "a-real-looking-key");
    expect(probeIn(boundary())).toBe(false);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon");
    expect(probeIn(boundary())).toBe(true);
    vi.stubEnv("NODE_ENV", "production");
    expect(probeIn(boundary())).toBe(false);
  });

  it("is written so a production build can drop it: one build-time condition guards the only use", () => {
    const source = readFileSync(new URL("../../components/chat/PanelErrorBoundary.tsx", import.meta.url), "utf8");
    expect(source.match(/<PanelFaultProbe\b/g)).toHaveLength(1);
    expect(source).toMatch(/process\.env\.NODE_ENV !== "production" && onTestHarness\(\) \? \(\s*<PanelFaultProbe\b/);
    // The key is read where a bundle with no `process` cannot break the page (chat-membership-badges).
    expect(source).toMatch(/try \{\s*return process\.env\.NEXT_PUBLIC_SUPABASE_ANON_KEY === "test-anon";\s*\} catch \{\s*return false;/);
    expect(source.match(/process\.env\.NEXT_PUBLIC_SUPABASE_ANON_KEY/g)).toHaveLength(1);
    // No query string or storage flag can turn it on.
    expect(source).not.toMatch(/localStorage|sessionStorage|location\.search|URLSearchParams/);
    expect(PANEL_FAULT_EVENT).toBe("chat-panel-fault");
  });

  it("targets a panel by name, or one of many by name@detail", () => {
    expect(panelFaultMatches("DM inbox", "DM inbox")).toBe(true);
    expect(panelFaultMatches("DM inbox", "Trading Desk")).toBe(false);
    expect(panelFaultMatches("Message attachments@m1", "Message attachments", "m1")).toBe(true);
    expect(panelFaultMatches("Message attachments@m1", "Message attachments", "m2")).toBe(false);
    expect(panelFaultMatches("Message attachments", "Message attachments", "m2")).toBe(true);
  });
});

describe("panel error helpers", () => {
  it("recognises a failed download of a panel's code", () => {
    expect(isChunkLoadError(Object.assign(new Error("x"), { name: "ChunkLoadError" }))).toBe(true);
    expect(isChunkLoadError(new Error("Loading chunk 123 failed.\n(error: https://x/_next/static/chunks/123.js)"))).toBe(true);
    expect(isChunkLoadError(new Error("Loading CSS chunk 9 failed"))).toBe(true);
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://x/a.js"))).toBe(true);
    expect(isChunkLoadError(new TypeError("error loading dynamically imported module"))).toBe(true);
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'map')"))).toBe(false);
    expect(isChunkLoadError(new TypeError("Failed to fetch"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError("ChunkLoadError")).toBe(false);
  });

  it("reports each error once and never throws", () => {
    const log = vi.fn();
    const error = new Error("boom");
    expect(reportPanelError("Reply panel", error, { detail: "m1" }, log)).toBe(true);
    expect(reportPanelError("Reply panel", error, { detail: "m1" }, log)).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]).toEqual(["[chat-panel-error] Reply panel (m1)", error, { panel: "Reply panel", detail: "m1" }]);
    expect(reportPanelError("Reply panel", new Error("again"), {}, log)).toBe(true);
    expect(reportPanelError("Reply panel", new Error("x"), {}, () => { throw new Error("no console"); })).toBe(false);
  });
});
