// #545 Rockwell Team email sign-in door: the search-jump fixture (current schema, /test/sql) on
// this test's own ports. Synthetic data only.
process.env.CHAT_FIXTURE_PORT||='54745';process.env.CHAT_APP_PORT||='3545';
await import('./chat-search-jump-fixture.mjs');
