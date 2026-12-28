export type FindItem = {
  label: string;
  hint: string;
  fullLabel?: string;
  locked?: boolean;
  select: (keyboard: boolean) => void;
};

export type FindOption =
  | { kind: "name"; item: FindItem }
  | { kind: "search" | "helper"; query: string };

const normalize = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

export function chatFind(text: string, items: readonly FindItem[], helper: boolean) {
  const query = text.slice(0, 200).trim();
  const options: FindOption[] = [];
  if (!query) return { options, initial: -1 };
  const needle = normalize(query);
  const starts: FindItem[] = [], contains: FindItem[] = [];
  for (const item of items) {
    if (item.locked) continue;
    const names = [item.label, item.fullLabel ?? ""].map(normalize);
    if (names.some((name) => {
      for (let at = name.indexOf(needle); at >= 0; at = name.indexOf(needle, at + 1)) {
        if (!at || !/[a-z0-9]/.test(name[at - 1])) return true;
      }
      return false;
    }))
      starts.push(item);
    else if (names.some((name) => name.includes(needle))) contains.push(item);
  }
  for (const item of [...starts, ...contains].slice(0, 6)) options.push({ kind: "name", item });
  if (query.length < 2) return { options, initial: options.length ? 0 : -1 };
  const initial = options.length || !helper ? 0 : 1;
  options.push({ kind: "search", query });
  if (helper) options.push({ kind: "helper", query });
  return { options, initial };
}
