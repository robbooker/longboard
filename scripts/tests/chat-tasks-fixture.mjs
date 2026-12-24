// Tasks browser test fixture: the search-jump fixture (current schema, every migration, /test/sql)
// on this test's own ports (app 3645, db 54845). Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54845';
process.env.CHAT_APP_PORT ||= '3645';
// The real database API sends a `date` column as "2026-12-21". The in-memory database would hand
// back a JavaScript Date (sent as "2026-12-21T00:00:00.000Z"), which is not what a task's week
// looks like in production, so here dates stay the text they are.
const { PGlite } = await import('@electric-sql/pglite');
const query = PGlite.prototype.query;
PGlite.prototype.query = function (sql, params, options) {
  return query.call(this, sql, params, { ...options, parsers: { 1082: (value) => value, ...options?.parsers } });
};
await import('./chat-search-jump-fixture.mjs');
