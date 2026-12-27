"use client";
// Card stacks in Dual and Quad: the new card page of a pane that already has cards. (An empty pane
// says to choose from the list in its top bar, as it always did.) Fetched when a pane first shows it
// (QuadChat.tsx), so it is not part of the view's first download.
import { useState } from "react";
import { STACK_FULL_NOTE } from "@/lib/chatCardStacks";
import type { QuadChoice } from "@/lib/chatQuad";
import QuadChoiceOptions from "./QuadChoiceOptions";
import stackStyles from "./CardStackFrame.module.css";

/** The new card page: the box that asks what goes here. The same choices as the pane's own picker. */
export default function QuadNewCardBox({ pane, choices, openDms, full, onAdd }: { pane: number; choices: QuadChoice[]; openDms: Array<string | null>; full: boolean; onAdd: (key: string) => void }) {
  const [key, setKey] = useState("");
  if (full)
    return (
      <div className={stackStyles.newCard} data-new-card="full">
        <h3>This pane is full</h3>
        <p role="status">{STACK_FULL_NOTE}</p>
      </div>
    );
  return (
    <form
      className={stackStyles.newCard}
      data-new-card
      onSubmit={(event) => {
        event.preventDefault();
        if (key) onAdd(key);
      }}
    >
      <h3>What do you want here?</h3>
      <label>
        {`Add a card to pane ${pane + 1}`}
        <select value={key} onChange={(event) => setKey(event.target.value)} data-new-card-select>
          <option value="">Choose…</option>
          <QuadChoiceOptions choices={choices} openDms={openDms} />
        </select>
      </label>
      <div className={stackStyles.newCardActions}>
        <button type="submit" data-primary disabled={!key}>
          Add card
        </button>
      </div>
      <p>
        {choices.some((c) => c.app) ? "Choose a room, an existing DM or an app." : "Choose a room or an existing DM."} Only
        conversations you can access appear here.
        {" Swipe the top of the pane, or use its arrows, to move between your cards."}
      </p>
    </form>
  );
}
