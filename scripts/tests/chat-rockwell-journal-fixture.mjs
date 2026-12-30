// The live database answers with plain days ("2026-01-23"). PGlite turns them into times, which a date box can't show.
import { PGlite } from '@electric-sql/pglite';

const query = PGlite.prototype.query;
PGlite.prototype.query = function (sql, params, options) {
  return query.call(this, sql, params, { ...options, parsers: { 1082: (value) => value, ...options?.parsers } });
};
await import('./chat-club-monday-reminders-fixture.mjs');
