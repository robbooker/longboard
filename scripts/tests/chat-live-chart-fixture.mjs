// Live Chart browser test fixture: the Tasks fixture (current schema, every migration, /test/sql)
// on this test's own ports (app 3963, db 55163). Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '55163';
process.env.CHAT_APP_PORT ||= '3963';
await import('./chat-tasks-fixture.mjs');
