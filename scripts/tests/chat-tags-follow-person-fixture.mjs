// #439 tags follow the person through name changes: the search-jump fixture (current schema,
// /test/sql and /test/exec) on this test's own ports, without #439's migration. The test seeds
// tags the way production has them (a name in the text only), renames members, then applies the
// migration through /test/exec and checks the backfill. Synthetic data only.
// #537's Webinars rooms (20261127130000) are left out too: that migration first checks that the
// functions it replaces are current, and record_chat_room_mentions is not until #439's is applied.
// #541's Rockwell rooms (20261129120000), #549's Public Webinar (20261130120000) and #550's IC Short Sellers
// (20261201120000) build on #537's and check the same functions, so they are left out as well.
// #562's club live chat (20261202120000) checks the club guard #537's migration leaves, so it is too.
// #567's Options Guy alerts (20261203120000) and #569's Options push (20261206120000) check the functions left before them, so they are too.
// #568's Public Webinar live chat (20261204120000) builds on #549's room, so it is too.
// #570's webinar attendees (20261207120000) references chat_stage_broadcasts (#524/#537), so it is too.
// #572's Rob Booker Bot rename (20261208120000) checks functions updated by #562 and #567, so it is too.
// #580's SS Mastermind by hand (20261210120000) checks the Rockwell and IC functions left out above, so it is too.
// #595's usage counter (20261215120000) has counting functions that read member columns added by the migrations left out above, so it is too.
// #597's IC Gainers rule (20261216120000) checks the room functions left out above, so it is too.
// #608's admin DMs (20261217120000) checks longboard_chat_dm_action as the migrations left out above leave it, so it is too.
process.env.CHAT_FIXTURE_PORT||='54639';process.env.CHAT_APP_PORT||='3439';
// #619's member location (20261223120000) reads merged_into, added by the merge migration left out above, so it is too.
// The Stock Club pick alert (20261227120000) guards chat_push_target as the push migrations left out above leave it, so it is too.
// Opening ic-webinar to Longboard members (20261230120000) guards the room functions left out above, so it is too.
// The Mgmt chat room (20270124120000) guards the room functions as the migrations left out above leave them, so it is too.
// The member's own AI (20270212120000) shares the room rule the migrations left out above leave, so it is too.
process.env.CHAT_FIXTURE_DEFER_MIGRATIONS=[process.env.CHAT_FIXTURE_DEFER_MIGRATIONS,'20270216120000_chat_big_news.sql','20270215120000_chat_your_bot_words.sql','20270214120000_chat_ai_replies.sql','20270213120000_chat_ai_private.sql','20270212120000_chat_personal_ai.sql','20270124120000_chat_mgmt_room.sql','20261230120000_chat_ic_webinar_open.sql','20261227120000_chat_club_pick_push.sql','20261223120000_chat_member_location.sql','20261217120000_chat_admin_dm_no_accept.sql','20261216120000_chat_ic_gets_gainers_reader.sql','20261215120000_chat_feature_usage.sql','20261111120000_chat_tags_follow_person.sql','20261111170000_chat_merge_linked_profiles.sql','20261127130000_chat_webinars_room.sql','20261129120000_chat_rockwell_rooms.sql','20261130120000_chat_public_webinar.sql','20261201120000_chat_ic_short_sellers.sql','20261202120000_chat_club_live_chat.sql','20261203120000_chat_options_alerts.sql','20261204120000_chat_public_webinar_live_chat.sql','20261205120000_chat_ic_chat_stage_copy.sql','20261206120000_chat_options_push.sql','20261207120000_chat_stage_attendees.sql','20261208120000_chat_rob_booker_bot.sql','20261210120000_chat_ss_mastermind_by_hand.sql'].filter(Boolean).join(',');
await import('./chat-search-jump-fixture.mjs');
