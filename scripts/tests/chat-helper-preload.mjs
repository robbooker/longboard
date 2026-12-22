// Booker Bot browser test: a stand-in for the model, loaded into the Next server. No request ever
// leaves this machine: every call to api.anthropic.com is written to a file the test reads (so it
// can check exactly what the server sent) and answered from here. A question containing
// "model down" gets an overloaded error, so the test can read the error line.
// Also loaded by chat-helper-multiview (the same stand-in, on that test's own port).
import { appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const port = new URL(process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3761').port;
const outbox = join(tmpdir(), `chat-helper-model-${port}.jsonl`);
const real = globalThis.fetch;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'request-id': 'req_test' } });
globalThis.fetch = async (url, init) => {
  const address = String(url?.url ?? url);
  if (!address.startsWith('https://api.anthropic.com/')) return real(url, init);
  const raw = typeof init?.body === 'string' ? init.body : url instanceof Request ? await url.clone().text() : String(init?.body ?? '{}');
  const body = JSON.parse(raw);
  appendFileSync(outbox, JSON.stringify(body) + '\n');
  const asked = JSON.stringify(body.messages?.at(-1)?.content ?? '');
  if (asked.includes('model down')) return json({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, 529);
  // The answer names the first webinar in the facts the server sent, like a model reading them would.
  const facts = body.system?.[1]?.text ?? '';
  const first = facts.split('\n').find(line => line.startsWith('- ')) ?? '';
  const name = first.match(/^- (.+?) \(room: (.+?)\)/);
  const text = name ? `Your next webinar is ${name[1]} in ${name[2]}.` : 'Your membership has no scheduled webinars.';
  // "tool <action> <json>" (chat-helper-multiview): the stand-in proposes that action, as a model would with a tool call.
  const last = body.messages?.at(-1)?.content, tool = (typeof last === 'string' ? last : '').match(/^tool (\w+) (\{.*\})$/);
  if (tool) return json({ id: 'msg_test', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: 'I can do that for you.' }, { type: 'tool_use', id: 'toolu_test', name: tool[1], input: JSON.parse(tool[2]) }], stop_reason: 'tool_use', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });
  return json({ id: 'msg_test', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });
};
