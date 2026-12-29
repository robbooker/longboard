import { chatLayoutOf } from "../juniper/layout";

export const supportsMenu = (theme: string) => !!chatLayoutOf(theme) || theme === "linden";

export function menuShape(theme: string, view: "dual" | "quad" | "six", width: number) {
  if (width < 1100 || !supportsMenu(theme)) return null;
  // Reserve two 420px working panes plus the outer padding and gap for the wide list.
  return theme === "rowan" && view === "dual" && width >= 1120 ? "full" : "narrow";
}

export function destination(shown: readonly (string | undefined)[], active: number, key: string) {
  const existing = shown[active] === key ? active : shown.indexOf(key);
  return { index: existing < 0 ? active : existing, place: existing < 0 };
}
