// Superstar Shorts pop-up alert: the search-jump fixture (current schema, /test/sql and
// /test/identity) on this test's own ports (app 3614, db 54814). Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54814';
process.env.CHAT_APP_PORT ||= '3614';
await import('./chat-search-jump-fixture.mjs');
