// BSC Inner Circle room browser test fixture: the Tasks fixture (current schema, every migration,
// /test/sql) on this test's own ports (app 3967, db 55167). Synthetic data only.
process.env.CHAT_FIXTURE_PORT ||= '55167';
process.env.CHAT_APP_PORT ||= '3967';
await import('./chat-tasks-fixture.mjs');
