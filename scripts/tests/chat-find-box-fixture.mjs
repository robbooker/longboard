// The Find box at the top of the left column: the search-jump fixture (current schema, /test/sql)
// on this test's own ports. Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '55017';
process.env.CHAT_APP_PORT ||= '3817';
await import('./chat-search-jump-fixture.mjs');
