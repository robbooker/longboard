// #567 The Options Guy Alerts: the search-jump fixture (current schema, /test/sql)
// on this test's own ports. Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54767';
process.env.CHAT_APP_PORT ||= '3567';
await import('./chat-search-jump-fixture.mjs');
