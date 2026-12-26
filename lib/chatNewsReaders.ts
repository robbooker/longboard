// #383 / #387 News: the two reads of market headlines that the Producer's morning run borrows from
// the News area (its FMP read, and its Polygon read for one ticker or the whole market, each behind
// the News Feed's own short cache). A public file of the News area, open to
// app/api/producer/morning/route.ts only (docs/chat-area-walls.md). No code of its own: the readers,
// their caches, time limits and test resets stay in lib/chatNewsFmp.ts and lib/chatNewsPolygon.ts.
export { readFmpNews } from "./chatNewsFmp";
export { cachedNews } from "./chatNewsPolygon";
