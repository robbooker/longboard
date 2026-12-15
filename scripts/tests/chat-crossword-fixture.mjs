// Weekly Crossword browser test fixture: search-jump fixture (current schema, /test/sql and
// /test/identity) on this test's own ports (app 3602, db 54802). Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54802';
process.env.CHAT_APP_PORT ||= '3602';
// The real database API sends a `date` column as "2026-12-13". The in-memory database would hand
// back a JavaScript Date (sent as "2026-12-13T00:00:00.000Z"), which no publish date ever looks
// like, so here dates stay the text they are.
const { PGlite } = await import('@electric-sql/pglite');
const query = PGlite.prototype.query;
PGlite.prototype.query = function (sql, params, options) {
  return query.call(this, sql, params, { ...options, parsers: { 1082: (value) => value, ...options?.parsers } });
};
await import('./chat-search-jump-fixture.mjs');
