// Loaded into the Next dev server for chat-dm-live-browser.mjs.
// - The server's Ably REST publishes go to the test's local hub (chat-event-stream-preload.mjs).
// - The test can turn the live-DM switch off and on while the server runs, as a new deployment
//   with CHAT_DM_LIVE=off would: while the file below holds "off", CHAT_DM_LIVE is "off".
//   (The hub's port is in the name, so a run on shifted ports has its own file.)
import './chat-event-stream-preload.mjs';
import { readFileSync } from 'node:fs';
const SWITCH='/tmp/chat-dm-live-switch-54597';
const read=()=>{let off=false;try{off=readFileSync(SWITCH,'utf8').trim()==='off';}catch{}
 if(off)process.env.CHAT_DM_LIVE='off';else if(process.env.CHAT_DM_LIVE==='off')delete process.env.CHAT_DM_LIVE;};
read();
setInterval(read,250).unref();
