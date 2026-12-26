// #328 Polls: the words a poll post starts with, and how the chat recognises one. A poll is a chat
// message whose body is POLL_PREFIX + question (lib/chatPolls.ts has the rules and the shapes).
// A public file of the Polls area (docs/chat-area-walls.md): keep it free of imports, database and
// network code. Moved here unchanged from lib/chatPolls.ts, which passes it on.

export const POLL_PREFIX = "📊 Poll: ";

/** A message that may be a poll (the poll card checks the record; other messages show as text). */
export const isPollBody = (body: string | null | undefined) => !!body && body.startsWith(POLL_PREFIX);
export const pollQuestionFromBody = (body: string) =>
  isPollBody(body) ? body.slice(POLL_PREFIX.length) : body;
