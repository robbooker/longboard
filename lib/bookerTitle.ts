/** Short browser tab title for the chat site: `BOOKER · <name>`, or `BOOKER` when empty. */
export function bookerTitle(name?: string | null): string {
  const trimmed = name?.trim();
  return trimmed ? `BOOKER · ${trimmed}` : "BOOKER";
}
