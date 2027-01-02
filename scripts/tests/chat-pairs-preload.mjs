// Local daily bars only. Refuse any other request to the price service.
const original = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input?.url ?? input);
  if (url.hostname !== "api.polygon.io") return original(input, init);
  const match = url.pathname.match(/^\/v2\/aggs\/ticker\/([^/]+)\/range\/1\/day\/([\d-]+)\/([\d-]+)$/);
  if (!match) return new Response(null, { status: 404 });
  const [, symbol, start, end] = match;
  const seed = [...symbol].reduce((s, c) => s + c.charCodeAt(0), 0);
  const results = [];
  for (let t = Date.parse(start), i = 0; t <= Date.parse(end); t += 86400000, i++) {
    results.push({ t, c: 100 + i / 30 + Math.sin(i / 7 + seed) * 4 + Math.cos(i / (10 + (seed % 17))) * 6 });
  }
  return Response.json({ results });
};
