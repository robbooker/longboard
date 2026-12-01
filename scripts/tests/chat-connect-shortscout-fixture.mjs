// #580 Connect ShortScout visibility test fixture: search-jump fixture (current schema, /test/sql)
// on this test's own ports. Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54780';
process.env.CHAT_APP_PORT ||= '3580';
await import('./chat-search-jump-fixture.mjs');
