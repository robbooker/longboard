// The search-jump fixture on this test's own ports, without #301's migration: the test seeds
// nested replies the way production has them, then applies the migration through /test/exec.
process.env.CHAT_FIXTURE_PORT||='54591';process.env.CHAT_APP_PORT||='3391';
// Part C fingerprints the event and send definitions installed by #301.
process.env.CHAT_FIXTURE_DEFER_MIGRATIONS='20261023120000_chat_single_level_replies.sql,20270214120000_chat_ai_replies.sql,20270215120000_chat_your_bot_words.sql';
await import('./chat-search-jump-fixture.mjs');
