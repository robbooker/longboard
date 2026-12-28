// Figtree (erikdkennedy/figtree, the variable latin file Google Fonts serves) for the chat's Juniper
// theme: one variable file, weights 300-900, served as a static file (public/fonts/figtree, licence
// OFL.txt beside it). Loaded the way Linden's font is (lib/chatLindenFont.ts): nothing in the chat's
// stylesheets or first load names the file, and the @font-face rule is added to the page only once
// the Juniper theme is on screen, so no other theme ever fetches it. The face has a family name of
// its own, "Juniper Figtree", so nothing else on the page picks it up.
export const CHAT_JUNIPER_FONT_URL = "/fonts/figtree/Figtree-var-latin.woff2";
export const CHAT_JUNIPER_FONT_CSS = `@font-face{font-family:"Juniper Figtree";src:url("${CHAT_JUNIPER_FONT_URL}") format("woff2");font-weight:300 900;font-style:normal;font-display:swap}`;

type FontDocument = Pick<Document, "createElement" | "querySelector"> & { head: Pick<HTMLHeadElement, "appendChild"> };

/** Adds the Figtree @font-face rule to the page, once. Does nothing on the server. */
export function ensureChatJuniperFont(doc: FontDocument | undefined = typeof document === "undefined" ? undefined : document): void {
  if (!doc || doc.querySelector("style[data-chat-juniper-font]")) return;
  const style = doc.createElement("style");
  style.setAttribute("data-chat-juniper-font", "");
  style.textContent = CHAT_JUNIPER_FONT_CSS;
  doc.head.appendChild(style);
}
