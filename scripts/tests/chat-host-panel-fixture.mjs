// #573 Pop-out host panel: the search-jump fixture (current schema, every migration, /test/sql) on
// this test's own ports. Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54773';
process.env.CHAT_APP_PORT ||= '3573';
await import('./chat-search-jump-fixture.mjs');
