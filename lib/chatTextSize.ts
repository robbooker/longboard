/**
 * The chat's "Text size" setting: five steps, from Small to Largest. Default is the size the chat
 * has always had, so nobody sees a change until they pick another step.
 *
 * How it scales: the step is written as `data-chat-text-size` on the chat's root (and on <body>
 * while the chat is open, for dialogs drawn outside the root). components/chat/chatTextSize.css
 * turns it into one number, `--chat-text-scale`, and the chat's own style sheets multiply their
 * type sizes by it. At Default the number is 1, so every size is exactly what it was.
 *
 * Kept like the theme (lib/chatTheme.ts): this device holds a copy (storage, and a cookie so the
 * server draws the right size on the first paint), and the member's account holds the choice so it
 * follows them to other devices.
 */
export const CHAT_TEXT_SIZES = [
  { id: "s", label: "Small", scale: 0.9 },
  { id: "m", label: "Default", scale: 1 },
  { id: "l", label: "Large", scale: 1.12 },
  { id: "xl", label: "Larger", scale: 1.25 },
  { id: "xxl", label: "Largest", scale: 1.4 },
] as const satisfies ReadonlyArray<{ id: string; label: string; scale: number }>;
export type ChatTextSize = (typeof CHAT_TEXT_SIZES)[number]["id"];
export const CHAT_TEXT_SIZE_IDS = CHAT_TEXT_SIZES.map((size) => size.id) as readonly ChatTextSize[];
export const CHAT_TEXT_SIZE_DEFAULT: ChatTextSize = "m";
/** Where chat keeps the choice in this browser. */
export const CHAT_TEXT_SIZE_KEY = "longboard-chat-text-size-v1";
/** Mirrors the stored choice so the server can draw the saved size on the first paint. */
export const CHAT_TEXT_SIZE_COOKIE = "longboard-chat-text-size";
/** Where the member finds the setting; the Helper says so after it changes the size. */
export const CHAT_TEXT_SIZE_WHERE = "Profile settings";

export function parseChatTextSize(value: unknown): ChatTextSize | null {
  return CHAT_TEXT_SIZE_IDS.find((id) => id === value) ?? null;
}

export function chatTextSizeLabel(size: ChatTextSize): string {
  return CHAT_TEXT_SIZES.find((known) => known.id === size)?.label ?? size;
}

export function chatTextSizeScale(size: ChatTextSize): number {
  return CHAT_TEXT_SIZES.find((known) => known.id === size)?.scale ?? 1;
}

export function chatTextSizeCookie(size: ChatTextSize): string {
  return `${CHAT_TEXT_SIZE_COOKIE}=${size}; Path=/chat; Max-Age=31536000; SameSite=Lax`;
}

/** The saved size as the server reads it from the request's cookies, for the first paint. Null: nothing saved. */
export function chatTextSizeFromCookies(jar: { get(name: string): { value: string } | undefined }): ChatTextSize | null {
  return parseChatTextSize(jar.get(CHAT_TEXT_SIZE_COOKIE)?.value);
}

/** The same cookie, read in the browser from `document.cookie`. */
export function chatTextSizeFromCookieHeader(header: string): ChatTextSize | null {
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === CHAT_TEXT_SIZE_COOKIE) return parseChatTextSize(part.slice(at + 1).trim());
  }
  return null;
}

export const CHAT_TEXT_SIZE_STEPS = ["bigger", "smaller"] as const;
export type ChatTextSizeStep = (typeof CHAT_TEXT_SIZE_STEPS)[number];

/** One step up or down from a size. Null at the end of the list: there is no bigger or smaller step. */
export function stepChatTextSize(from: ChatTextSize, step: ChatTextSizeStep): ChatTextSize | null {
  const at = CHAT_TEXT_SIZE_IDS.indexOf(from);
  return CHAT_TEXT_SIZE_IDS[at + (step === "bigger" ? 1 : -1)] ?? null;
}

/** How long a change waits before it is saved to the account, so quick clicking saves once. */
export const CHAT_TEXT_SIZE_SAVE_DELAY_MS = 800;

/**
 * One text size for the whole chat app, on the pattern of createChatThemeStore. `read` loads this
 * device's copy and `write` saves it (storage and the first-paint cookie). `saveAccount` sends a
 * change to the member's account (debounced, never awaited) and `adoptAccount` applies what the
 * account holds once it is read. A change saved in another tab arrives through `sync`.
 */
export function createChatTextSizeStore(io: {
  read: () => ChatTextSize | null;
  write: (size: ChatTextSize) => void;
  saveAccount?: (size: ChatTextSize) => void;
  schedule?: (run: () => void, ms: number) => () => void;
}) {
  let current: ChatTextSize | null = null,
    chosenHere = false,
    cancelSave: (() => void) | null = null,
    waiting: ChatTextSize | null = null;
  const schedule =
    io.schedule ??
    ((run: () => void, ms: number) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    });
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  const get = (): ChatTextSize => {
    if (current === null) current = io.read() ?? CHAT_TEXT_SIZE_DEFAULT;
    return current;
  };
  return {
    get,
    /** The member picked a size: show it everywhere now, cache it, and save it to the account shortly. */
    set(size: ChatTextSize) {
      if (!parseChatTextSize(size)) return;
      io.write(size);
      chosenHere = true;
      cancelSave?.();
      if (io.saveAccount) {
        const save = io.saveAccount;
        waiting = size;
        cancelSave = schedule(() => {
          cancelSave = waiting = null;
          save(size);
        }, CHAT_TEXT_SIZE_SAVE_DELAY_MS);
      }
      if (size === get()) return;
      current = size;
      notify();
    },
    /**
     * The account's saved size, read after the page loads. When it differs from this device's copy
     * it wins and refreshes the cache, unless the member already picked one on this page.
     * Null (never chosen on any device) keeps the device's size; the first change saves it.
     */
    adoptAccount(saved: unknown) {
      const size = parseChatTextSize(saved);
      if (!size || chosenHere) return;
      if (size !== get()) {
        current = size;
        notify();
      }
      io.write(size);
    },
    /** Another tab saved a size: show it here too, without saving it again. */
    sync(saved: unknown) {
      const size = parseChatTextSize(saved);
      if (!size) return;
      // That tab saves it to the account; a change still waiting here must not overwrite it.
      cancelSave?.();
      cancelSave = waiting = null;
      if (size === get()) return;
      current = size;
      notify();
    },
    /** The page is going away with a change still waiting: save it to the account now. */
    saveWaiting() {
      const size = waiting;
      if (size === null) return;
      cancelSave?.();
      cancelSave = waiting = null;
      io.saveAccount?.(size);
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
