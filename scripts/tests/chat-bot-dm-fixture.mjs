// Booker Bot DM browser test fixture: search-jump fixture (current schema, /test/sql and
// /test/identity) on this test's own ports (app 3613, db 54813). Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54813';
process.env.CHAT_APP_PORT ||= '3613';
await import('./chat-search-jump-fixture.mjs');
