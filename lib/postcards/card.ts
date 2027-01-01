export const CARDS_PER_REQUEST = 30;
export type Row = { label: string; value: string; detail?: string; bar?: number };
export type Postcard<Kind extends string = string> = {
  kind: Kind;
  stamp: string;
  title: string;
  sub: string;
  rows: Row[];
  note?: string;
  description?: string;
};
export function postcardBody(c: Postcard) {
  return [
    c.title,
    c.sub,
    c.description,
    ...c.rows.map((r) => [r.label, r.detail, r.value].filter(Boolean).join(" · ")),
    c.note,
  ]
    .filter(Boolean)
    .join("\n");
}
const positive = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
export function usableFloat(s: {
  float?: number | null;
  checked?: string;
  splits?: { execution_date: string }[];
}) {
  if (
    !positive(s.float) ||
    !s.checked ||
    !s.splits ||
    // The day of a split counts too: the count may have been read before it changed.
    s.splits.some((x) => !x.execution_date || x.execution_date >= s.checked!)
  )
    return null;
  return s.float;
}
