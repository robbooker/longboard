// Paper Mono (paper-design/paper-mono v1.000) for the chat's Paper Mono theme: one variable file,
// weights 100-800, served as a static file (public/fonts/paper-mono, licence OFL.txt beside it).
// Nothing in the chat's stylesheets or first load names the file. The @font-face rule is added to
// the page only once the Paper Mono theme is on screen, so no other theme (and no test that bundles
// chat components) ever fetches or even knows about the font.
export const CHAT_PAPER_FONT_URL = "/fonts/paper-mono/PaperMono-var.woff2";
export const CHAT_PAPER_FONT_CSS = `@font-face{font-family:"Paper Mono";src:url("${CHAT_PAPER_FONT_URL}") format("woff2");font-weight:100 800;font-style:normal;font-display:swap}`;

type FontDocument = Pick<Document, "createElement" | "querySelector"> & { head: Pick<HTMLHeadElement, "appendChild"> };

/** Adds the Paper Mono @font-face rule to the page, once. Does nothing on the server. */
export function ensureChatPaperFont(doc: FontDocument | undefined = typeof document === "undefined" ? undefined : document): void {
  if (!doc || doc.querySelector("style[data-chat-paper-font]")) return;
  const style = doc.createElement("style");
  style.setAttribute("data-chat-paper-font", "");
  style.textContent = CHAT_PAPER_FONT_CSS;
  doc.head.appendChild(style);
}
