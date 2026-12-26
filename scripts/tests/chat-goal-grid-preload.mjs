// Goal Grid browser test: a stand-in for the model behind Tips, loaded into the Next server. No
// request ever leaves this machine: every call to generativelanguage.googleapis.com is written to a
// file the test reads (so it can check exactly what the server sent, headers included) and answered
// from here in Gemini's shape. A question containing "model down" gets a server error, so the test
// can read the friendly failure; one containing "weather" gets the note the model gives for a
// question that is not about the grid.
import { appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const port = new URL(process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3766').port;
const outbox = join(tmpdir(), `chat-goal-grid-model-${port}.jsonl`);
const real = globalThis.fetch;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ANSWERS = {
  suggest_areas: { suggestions: [{ text: 'Food' }, { text: 'Training plan' }, { text: 'Recovery' }], note: 'Three areas a 10k leans on.' },
  suggest_actions: { suggestions: [{ text: 'No screens after 9pm' }, { text: 'Same wake-up time daily' }] },
  review: { suggestions: [{ text: 'Your goal has no date. Add the race day.' }, { text: 'Start with Sleep: it has the only action so far.' }] },
  question: { suggestions: [{ text: 'Start with the area that has the fewest actions.' }] },
};
globalThis.fetch = async (url, init) => {
  const address = String(url?.url ?? url);
  if (!address.startsWith('https://generativelanguage.googleapis.com/')) return real(url, init);
  const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
  appendFileSync(outbox, JSON.stringify({ url: address, headers: Object.keys(init?.headers ?? {}), body }) + '\n');
  const asked = JSON.parse(body.contents?.[0]?.parts?.[0]?.text ?? '{}');
  if (String(asked.question ?? '').includes('model down')) return json({ error: { code: 503, message: 'The model is overloaded.', status: 'UNAVAILABLE' } }, 503);
  // Nothing to do with the grid: the note the model is told to give, and no suggestions.
  if (String(asked.question ?? '').includes('weather')) return json({ candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify({ suggestions: [], note: 'I can help with your goal grid. Try asking how to start, or what to put in an area.' }) }] }, finishReason: 'STOP' }] });
  return json({ candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(ANSWERS[asked.task] ?? { suggestions: [] }) }] }, finishReason: 'STOP' }] });
};
