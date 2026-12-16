// Rob Booker TV browser test fixture: the search-jump fixture (current schema with every migration,
// /test/sql) on this test's own ports (app 3688, db 54888). Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54888';
process.env.CHAT_APP_PORT ||= '3688';
await import('./chat-search-jump-fixture.mjs');
