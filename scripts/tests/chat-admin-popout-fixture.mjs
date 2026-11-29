// #542 the admins' chat-only window: the search-jump fixture (current schema, every migration,
// /test/sql) on this test's own ports. Synthetic data only.
process.env.CHAT_FIXTURE_PORT||='54742';process.env.CHAT_APP_PORT||='3542';
await import('./chat-search-jump-fixture.mjs');
