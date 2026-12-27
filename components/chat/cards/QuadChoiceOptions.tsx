import type { QuadChoice } from "@/lib/chatQuad";

/**
 * The pane's choices as <option>s: rooms, Direct messages and DMs, then apps, then live video.
 * The same room, DM or app may be on more than one pane. A conversation open inside a Direct
 * messages pane is still offered there only (#660).
 */
export default function QuadChoiceOptions({ choices, openDms }: { choices: QuadChoice[]; openDms: Array<string | null> }) {
  return (
    <>
      {choices.map((c) =>
        c.app || c.video ? null : (
          <option key={c.key} value={c.key} disabled={!!c.conversationId && openDms.includes(c.conversationId)}>
            {c.room ? "# " : ""}
            {c.label}
          </option>
        ),
      )}
      {/* #406: apps from the sidebar's Apps section (the Reader). */}
      {choices.some((c) => c.app) && (
        <optgroup label="Apps">
          {choices.map((c) =>
            c.app ? (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ) : null,
          )}
        </optgroup>
      )}
      {/* #506: just a room's live video (the webinar), with no chat. */}
      {choices.some((c) => c.video) && (
        <optgroup label="Live video only">
          {choices.map((c) =>
            c.video ? (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ) : null,
          )}
        </optgroup>
      )}
    </>
  );
}
