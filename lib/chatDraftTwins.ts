// One draft per conversation per window, wherever it is on screen.
//
// Card stacks let the same room (or DM) be on two panes at once, and both composers save their
// draft under the same key. Left alone, the empty one would wipe the other's saved draft, and a
// message sent from one would stay typed in the other. So composers of the same conversation are
// "twins": what is typed in one shows in the other, and sending from one clears both.

type Listener = (text: string) => void;
const twins = new Map<string, Set<Listener>>();

/**
 * Joins the composers of `token` (owner + conversation). `listener` gets the text whenever a twin
 * changes it. Returns `publish` (this composer's text changed) and `leave`.
 */
export function joinDraftTwins(token: string, listener: Listener): { publish: (text: string) => void; leave: () => void } {
  let set = twins.get(token);
  if (!set) twins.set(token, (set = new Set()));
  set.add(listener);
  const mine = set;
  return {
    publish: (text) => {
      for (const each of [...mine]) if (each !== listener) each(text);
    },
    leave: () => {
      mine.delete(listener);
      if (!mine.size && twins.get(token) === mine) twins.delete(token);
    },
  };
}

/** For tests. */
export const draftTwinCount = (token: string) => twins.get(token)?.size ?? 0;
