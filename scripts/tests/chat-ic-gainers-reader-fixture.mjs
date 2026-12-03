// #597 IC Short Sellers -> Gainers (room, Table, Balloons) and Reader browser test fixture:
// the search-jump fixture (current schema, /test/sql) on this test's own ports. Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '54797';
process.env.CHAT_APP_PORT ||= '3597';
await import('./chat-search-jump-fixture.mjs');
