// #573 Polls for the host: what the stage's poll route and the pop-out host panel (Studio and Stage)
// need from the Polls area, and nothing else: the poll as the host may see it (live counts before
// the host votes, never who voted on an anonymous poll) and its two shapes. A public file of the
// Polls area, open to those two files only (docs/chat-area-walls.md). No code of its own: the
// rules stay in lib/chatPolls.ts.
export { shapeHostPoll, type ChatPoll, type RawPoll } from "./chatPolls";
