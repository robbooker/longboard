// Studio mini Gainers table browser test fixture: search-jump fixture (current schema, /test/sql)
// on this test's own ports (app 3603, db 54803). Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54803';
process.env.CHAT_APP_PORT ||= '3603';
await import('./chat-search-jump-fixture.mjs');
