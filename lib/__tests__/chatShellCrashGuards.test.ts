// Crash containment, step 3 (#659): the room list, the top bar and each message sit in their own
// boundary. Driven the way chatPanelErrorBoundary.test.ts drives the class (the tests run without
// a browser); scripts/tests/chat-crash-guards-browser.mjs proves the same in a real one.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import PanelErrorBoundary, { type PanelErrorBoundaryProps } from "@/components/chat/PanelErrorBoundary";
import { ChatHeaderGuard, RoomNavGuard } from "@/components/chat/room/ShellGuards";
import RoomMessageRow, { type RoomMessageRowProps } from "@/components/chat/RoomMessageRow";
import type { PublicChatMessage } from "@/lib/publicChat";

type Driven = PanelErrorBoundary & { html: () => string; fail: (error: unknown) => void };

/** The boundary a guard element draws, driven by hand: fail() is what React does on a throw. */
function drive(element: ReactElement): Driven {
  expect(element.type).toBe(PanelErrorBoundary);
  const b = new PanelErrorBoundary(element.props as PanelErrorBoundaryProps) as Driven;
  b.setState = ((update: unknown) => {
    const next = typeof update === "function" ? (update as (s: typeof b.state) => Partial<typeof b.state>)(b.state) : update;
    b.state = { ...b.state, ...(next as object) };
  }) as typeof b.setState;
  b.html = () => renderToStaticMarkup(b.render() as ReactElement);
  b.fail = (error) => {
    b.setState(PanelErrorBoundary.getDerivedStateFromError(error) as typeof b.state);
    b.componentDidCatch(error, { componentStack: "\n    at Part" });
  };
  return b;
}

/** The screen around one part: the part's own boundary output between its neighbours. */
const screen = (parts: { nav: ReactNode; header: ReactNode; rows: ReactNode[] }) =>
  renderToStaticMarkup(
    createElement("main", null, parts.nav, createElement("section", null, parts.header, createElement("div", { role: "log" }, ...parts.rows), createElement("textarea", { "aria-label": "Message LB" }))),
  );

const nav = () => RoomNavGuard({ navRef: { current: null }, room: "main", allowedRooms: ["main", "social", "gainers"], popout: false, inert: false, setDmSidebarHost: () => {}, onClose: () => {}, overlayOpen: false, children: createElement("nav", null, "the real room list") });
const header = (onShowRooms?: () => void) => ChatHeaderGuard({ room: "main", onShowRooms, children: createElement("header", null, "the real top bar") });

const message = (id: string, more: Partial<PublicChatMessage> = {}) => ({ id, body: `secret words of ${id}`, author_label: "Private Name", created_at: "2026-12-23T15:00:00.000Z", member_id: "m-1", ...more }) as PublicChatMessage;
const row = (m: PublicChatMessage, more: Partial<RoomMessageRowProps> = {}) =>
  (RoomMessageRow as unknown as { type: (props: RoomMessageRowProps) => ReactElement }).type({ message: m, room: "main", unreadStart: false, ...more } as RoomMessageRowProps);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the room list's boundary", () => {
  it("a crash shows Try again, Reload the page and a bare link to each room; the rest of the screen is there", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const b = drive(nav());
    expect(b.html()).toBe("<nav>the real room list</nav>");
    b.fail(new Error("boom"));
    const html = screen({ nav: b.render(), header: createElement("header", null, "the real top bar"), rows: [createElement("article", { key: 1 }, "one message")] });
    expect(html).toContain("The room list had a problem.");
    expect(html).toContain(">Try again</button>");
    expect(html).toContain(">Reload the page</button>");
    // Still the navigation landmark, with a plain address per room the member may open (no others).
    expect(html).toContain('id="chat-room-navigation"');
    expect(html).toContain('aria-label="Chat rooms"');
    expect(html).toContain('<a href="/chat?room=main" aria-current="page">LB</a>');
    expect(html).toContain('<a href="/chat?room=social">Social</a>');
    expect(html).toContain('<a href="/chat?room=gainers">Gainers</a>');
    expect(html).not.toContain("room=admins");
    expect(html).not.toContain("the real room list");
    // Everything else is untouched.
    expect(html).toContain("the real top bar");
    expect(html).toContain("one message");
    expect(html).toContain('<textarea aria-label="Message LB">');
    expect(html).not.toContain("\u2014");
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toBe("[chat-panel-error] Room list");
    b.retry();
    expect(b.html()).toBe("<nav>the real room list</nav>");
  });

  it("a pop-out window's links stay in the pop-out, and the list is out of reach when the real one would be", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const b = drive(RoomNavGuard({ navRef: { current: null }, room: "social", allowedRooms: ["main", "social"], popout: true, inert: true, setDmSidebarHost: () => {}, onClose: () => {}, overlayOpen: false, children: null }));
    b.fail(new Error("boom"));
    expect(b.html()).toContain('href="/chat?room=main&amp;popout=1"');
    expect(b.html()).toMatch(/<nav[^>]* inert=""/);
  });
});

describe("the room list's fallback in a narrow window", () => {
  it("has the list's own Back to chat button, and Escape closes it only while it lies over the chat", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const close = vi.fn();
    const open = (overlayOpen: boolean) => {
      const b = drive(RoomNavGuard({ navRef: { current: null }, room: "main", allowedRooms: ["main"], popout: false, inert: false, setDmSidebarHost: () => {}, onClose: close, overlayOpen, children: null }));
      b.fail(new Error("boom"));
      return b;
    };
    const b = open(true);
    expect(b.html()).toContain(">Back to chat →</button>");
    const navEl = b.render() as ReactElement<{ onKeyDown: (event: { key: string; preventDefault: () => void }) => void; children: ReactElement<{ onClick: () => void }>[] }>;
    navEl.props.children[0].props.onClick();
    expect(close).toHaveBeenCalledTimes(1);
    const prevent = vi.fn();
    navEl.props.onKeyDown({ key: "Tab", preventDefault: prevent });
    expect(close).toHaveBeenCalledTimes(1);
    navEl.props.onKeyDown({ key: "Escape", preventDefault: prevent });
    expect(close).toHaveBeenCalledTimes(2);
    expect(prevent).toHaveBeenCalledTimes(1);
    (open(false).render() as typeof navEl).props.onKeyDown({ key: "Escape", preventDefault: prevent });
    expect(close).toHaveBeenCalledTimes(2);
  });
});

describe("the fallback's role", () => {
  it("one of many (inline) is a polite status; a whole panel is an alert", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const inline = drive(row(message("m-9")));
    inline.fail(new Error("boom"));
    expect(inline.html()).toContain('role="status"');
    expect(inline.html()).not.toContain('role="alert"');
    const panel = drive(createElement(PanelErrorBoundary, { name: "Search" } as PanelErrorBoundaryProps));
    panel.fail(new Error("boom"));
    expect(panel.html()).toContain('role="alert"');
    // Only a whole message's line spans the message; the lines inside a message stay in the text column.
    const css = readFileSync(new URL("../../components/chat/PanelErrorBoundary.module.css", import.meta.url), "utf8");
    expect(css).toContain('article[data-message-error] > .fallback[data-variant="inline"] { grid-column: 1 / -1; }');
    expect(css).not.toMatch(/(^|\n)article > \.fallback/);
  });
});

describe("the top bar's boundary", () => {
  it("a crash shows a small bar with Try again and Reload the page; the room list, messages and composer are there", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const b = drive(header());
    expect(b.html()).toBe("<header>the real top bar</header>");
    b.fail(new Error("boom"));
    const html = screen({ nav: createElement("nav", null, "the real room list"), header: b.render(), rows: [createElement("article", { key: 1 }, "one message")] });
    expect(html).toMatch(/<header[^>]*data-header-fallback/);
    expect(html).toContain("The top bar had a problem.");
    expect(html).toContain(">Try again</button>");
    expect(html).toContain(">Reload the page</button>");
    expect(html).not.toContain("All chats");
    expect(html).toContain("the real room list");
    expect(html).toContain("one message");
    expect(html).toContain('<textarea aria-label="Message LB">');
    expect(log.mock.calls[0][0]).toBe("[chat-panel-error] Chat header");
  });

  it("on a phone the fallback keeps a way back to the room list", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const back = vi.fn();
    const b = drive(header(back));
    b.fail(new Error("boom"));
    expect(b.html()).toContain(">All chats</button>");
    const actions = (b.props.fallbackActions as ReactElement<{ onClick: () => void }>).props;
    actions.onClick();
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("opening another room mounts the room list and the top bar again", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const b of [drive(nav()), drive(header())]) {
      b.fail(new Error("boom"));
      b.componentDidUpdate({ ...b.props, resetKey: "social" }, { ...b.state });
      expect(b.state).toMatchObject({ failed: false, attempt: 1 });
    }
  });
});

describe("each message's boundary", () => {
  it("one message that cannot be drawn shows a small line in its own place; the others, the unread line and the composer stay", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = drive(row(message("m-2"), { unreadStart: true }));
    bad.fail(new Error("boom"));
    const html = screen({
      nav: createElement("nav", null, "the real room list"),
      header: createElement("header", null, "the real top bar"),
      rows: [createElement("article", { key: 1, id: "chat-message-m-1" }, "first"), createElement("div", { key: 2 }, bad.render()), createElement("article", { key: 3, id: "chat-message-m-3" }, "third")],
    });
    // Same element and id as the message, so the unread line, jumps and scroll anchors find it.
    expect(html).toMatch(/<article[^>]*id="chat-message-m-2"[^>]*data-unread-start="true"[^>]*data-message-error/);
    expect(html).toContain("Unread starts here");
    expect(html).toContain("This message had a problem.");
    expect(html).toContain(">Try again</button>");
    expect(html).toContain('data-variant="inline"');
    expect(html).toContain('id="chat-message-m-1"');
    expect(html).toContain('id="chat-message-m-3"');
    expect(html).toContain('<textarea aria-label="Message LB">');
    // The report names the message by id only: no words, no name.
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toBe("[chat-panel-error] Message (m-2)");
    expect(log.mock.calls[0][2]).toEqual({ panel: "Message", detail: "m-2", stack: "\n    at Part" });
    expect(JSON.stringify([log.mock.calls[0][0], log.mock.calls[0][2]])).not.toMatch(/secret words|Private Name/);
    expect(html).not.toMatch(/secret words|Private Name/);
  });

  it("an edit or a delete mounts the message again; an unchanged message keeps its line (no retry by itself)", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const before = row(message("m-2"));
    const b = drive(before);
    b.fail(new Error("boom"));
    const same = row(message("m-2")).props as PanelErrorBoundaryProps;
    expect(same.resetKey).toBe(b.props.resetKey);
    b.componentDidUpdate(same, { ...b.state });
    expect(b.state.failed).toBe(true);
    const edited = row(message("m-2", { body: "fixed", edited_at: "2026-12-23T15:05:00.000Z" })).props as PanelErrorBoundaryProps;
    expect(edited.resetKey).not.toBe(b.props.resetKey);
    expect((row(message("m-2", { deleted_at: "2026-12-23T15:06:00.000Z" })).props as PanelErrorBoundaryProps).resetKey).not.toBe(b.props.resetKey);
    const failed = { ...b.state };
    (b as { props: PanelErrorBoundaryProps }).props = edited;
    b.componentDidUpdate(before.props as PanelErrorBoundaryProps, failed);
    expect(b.state).toMatchObject({ failed: false, attempt: 1 });
  });

  it("the words have a boundary of their own inside the message, so its name, time and menu stay", () => {
    const source = readFileSync(new URL("../../components/chat/RoomMessageRow.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/<PanelErrorBoundary name="Message text" detail=\{message\.id\} variant="inline" label="This message" resetKey=\{message\.body\}>\s*<MessageBody\b/);
    // The memo stays on the outside: a row whose props did not change is not drawn again.
    expect(source).toMatch(/const RoomMessageRow = memo\(function RoomMessageRow\(props: RoomMessageRowProps\) \{/);
    expect((RoomMessageRow as unknown as { $$typeof: symbol }).$$typeof).toBe(Symbol.for("react.memo"));
    for (const [file, name] of [["ChatReplyPanel.tsx", "Reply text"], ["DirectInbox.tsx", "DM text"]]) {
      expect(readFileSync(new URL(`../../components/chat/${file}`, import.meta.url), "utf8").match(new RegExp(`<PanelErrorBoundary name="${name}"`, "g"))).toHaveLength(2);
    }
  });
});

describe("where the boundaries sit", () => {
  it("the chat screen wraps the room list, the top bar and the message list, each on its own", () => {
    const source = readFileSync(new URL("../../components/chat/PublicChat.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/<RoomNavGuard\n[^<]*>\n\s*<RoomNav\b/);
    expect(source).toMatch(/<\/RoomNavGuard>/);
    expect(source).toMatch(/<ChatHeaderGuard\b[^\n]*>\n\s*<ChatHeader\b/);
    expect(source).toMatch(/<PanelErrorBoundary name="Message list" label="The messages" offerReload resetKey=\{room\}>\s*<RoomMessageList\b/);
  });

  it("Reload the page sits beside Try again only where asked, and extra actions go beside them", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const plain = drive(createElement(PanelErrorBoundary, { name: "Search" } as PanelErrorBoundaryProps));
    plain.fail(new Error("boom"));
    expect(plain.html()).not.toContain("Reload");
    const both = drive(createElement(PanelErrorBoundary, { name: "Message list", label: "The messages", offerReload: true, fallbackActions: createElement("button", null, "Extra") } as unknown as PanelErrorBoundaryProps));
    both.fail(new Error("boom"));
    expect(both.html()).toMatch(/The messages had a problem\.[\s\S]*Try again<\/button>[\s\S]*Reload the page<\/button>[\s\S]*Extra<\/button>/);
    // A failed download still offers Reload once, not twice.
    const missing = drive(createElement(PanelErrorBoundary, { name: "Message list", offerReload: true } as PanelErrorBoundaryProps));
    missing.fail(Object.assign(new Error("x"), { name: "ChunkLoadError" }));
    expect(missing.html().match(/Reload the page/g)).toHaveLength(1);
    expect(missing.html()).not.toContain("Try again");
  });
});
