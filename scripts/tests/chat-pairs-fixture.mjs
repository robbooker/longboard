// The pairs page: the search-jump fixture (current schema, every migration, /test/sql) on this
// test's own ports. Synthetic data only.
process.env.CHAT_FIXTURE_PORT||='55198';process.env.CHAT_APP_PORT||='3998';
await import('./chat-search-jump-fixture.mjs');
