// Inter (rsms/inter, the variable latin file the TV pages already ship from lib/fonts/inter) for the
// chat's Linden theme: one variable file, weights 400-600, served as a static file
// (public/fonts/inter, licence OFL.txt beside it). Loaded the way Paper Mono's font is
// (lib/chatPaperFont.ts): nothing in the chat's stylesheets or first load names the file. The
// @font-face rule is added to the page only once the Linden theme is on screen, so no other theme
// (and no test that bundles chat components) ever fetches or even knows about the font. The face
// has a family name of its own, "Linden Inter", so a theme that lists plain Inter as a fallback
// (Clean does) is not redrawn in it after a member has looked at Linden.
export const CHAT_LINDEN_FONT_URL = "/fonts/inter/Inter-var-latin.woff2";
export const CHAT_LINDEN_FONT_CSS = `@font-face{font-family:"Linden Inter";src:url("${CHAT_LINDEN_FONT_URL}") format("woff2");font-weight:400 600;font-style:normal;font-display:swap}`;

type FontDocument = Pick<Document, "createElement" | "querySelector"> & { head: Pick<HTMLHeadElement, "appendChild"> };

/** Adds the Inter @font-face rule to the page, once. Does nothing on the server. */
export function ensureChatLindenFont(doc: FontDocument | undefined = typeof document === "undefined" ? undefined : document): void {
  if (!doc || doc.querySelector("style[data-chat-linden-font]")) return;
  const style = doc.createElement("style");
  style.setAttribute("data-chat-linden-font", "");
  style.textContent = CHAT_LINDEN_FONT_CSS;
  doc.head.appendChild(style);
}
