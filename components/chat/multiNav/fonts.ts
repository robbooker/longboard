import { CHAT_LINDEN_FONT_URL } from "@/lib/chatLindenFont";

function face(name: string, path: string) {
  return `@font-face{font-family:"${name}";src:url("${path}") format("woff2");font-weight:400 700;font-style:normal;font-display:swap}`;
}

export function ensureLayoutFonts(theme: "rowan" | "alder") {
  const attr = `data-chat-${theme}-font`;
  if (document.querySelector(`style[${attr}]`)) return;
  const style = document.createElement("style");
  style.setAttribute(attr, "");
  style.textContent = theme === "rowan"
    ? face("Rowan Inter", CHAT_LINDEN_FONT_URL)
    : face("Alder Roboto", "/fonts/roboto/Roboto-var-latin.woff2") +
      face("Alder Mono", "/fonts/roboto/RobotoMono-var-latin.woff2");
  document.head.appendChild(style);
}
