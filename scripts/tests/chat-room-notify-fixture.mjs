// Synthetic PGlite + realtime protocol adapter. No production credentials/data.
// ROOM-NOTIFY: the shared chat fixture on this test's ports. ROOM_NOTIFY_PREMIGRATION=1 leaves the
// room-levels migration out, to check the app before that migration is applied. Later migrations
// that build on its table (the faster bell, 20261019150000, and Gainers push, 20261020130000, read chat_room_notification_levels)
// can only run after it, so they are left out too: the database is as it was before ROOM-NOTIFY.
// Room-adding migrations that rewrite its room-slug check (LB Review, What's New, Developers,
// #386 Booker Stock Club) need its table too, so they are left out as well, and so is the #391
// faster bell (20261110100000), which reads the room levels and the Booker Stock Club room rule.
// #443 What's New pictures (20261111143000) alters the What's New tables, so it goes with #302.
// #457 club admin posts (20261115120000) rewrites the club guard and two room-slug checks as #386
// and Runner Watch left them, so it goes with #386. #482 AI Insights (20261121130000) checks those room
// rules are exactly production's before adding its room, so it is left out too. #524's webinar
// notices (20261126120000) checks the club guard and queue_chat_push the same way, so it is too.
// #537's Webinars rooms (20261127130000) check the room rules, the room-slug checks and the functions
// those migrations left, and build on #524's table, so it is left out as well. #541's Rockwell rooms
// (20261129120000), #549's Public Webinar (20261130120000) and #550's IC Short Sellers rooms
// (20261201120000) check the functions left before them in the same way, so they are left out too.
// #562's club live chat (20261202120000) checks the club guard #537 left, so it is left out too.
// #567's Options Guy alerts (20261203120000) and #569's Options push (20261206120000) check the functions left before them, so they are too.
// #568's Public Webinar live chat (20261204120000) builds on #549's room and #524's broadcasts table, so it is too.
// #570's webinar attendees (20261207120000) references chat_stage_broadcasts (#524), so it is left out too.
// #572's Rob Booker Bot rename (20261208120000) checks functions updated by #562 and #567, so it is left out too.
// #580's SS Mastermind by hand (20261210120000) checks the Rockwell and IC functions left out here, so it is left out too.
// #595's usage counter (20261215120000) reads member columns added by migrations left out here, so it is left out too.
// #597's IC Gainers rule (20261216120000) checks the room functions left out here, so it is left out too.
// #608's admin DMs (20261217120000) checks longboard_chat_dm_action as the migrations left out above leave it, so it is too.
// The Stock Club pick alert (20261227120000) guards chat_push_target as the push migrations left out above leave it, so it is too.
// Opening ic-webinar to Longboard members (20261230120000) guards the room functions left out above, so it is too.
// The Stock Club webinar chat auto-clear (20261228120000) alters chat_stage_broadcasts (#524), left out above, so it is too.
// Booker Bot DMs (20270104120000) redefines longboard_chat_dm_action, chat_push_target and the bell reads as the migrations left out above leave them, so it is too.
// The broadcast host column (20270201120000) alters chat_stage_broadcasts, which the migrations left out above create, so it is too.
// The Mgmt chat room (20270124120000) guards the room functions and queue_chat_push as the migrations left out above leave them, so it is too.
// The member's own AI (20270212120000) shares the room rule the migrations left out above leave, so it is too.
import {readFile,writeFile,unlink} from 'node:fs/promises';
const target=new URL(`.chat-room-notify-fixture-${process.pid}.mjs`,import.meta.url);
let source=await readFile(new URL('chat-mobile-fixture.mjs',import.meta.url),'utf8');
source=source.replaceAll('54404','54596').replaceAll('3204','3396');
if(process.env.ROOM_NOTIFY_PREMIGRATION==='1')source=source.replace("const productionOnly=['","const productionOnly=['20270216120000_chat_big_news.sql','20270215120000_chat_your_bot_words.sql','20270214120000_chat_ai_replies.sql','20270213120000_chat_ai_private.sql','20270212120000_chat_personal_ai.sql','20270201120000_chat_stage_broadcast_host.sql','20270124120000_chat_mgmt_room.sql','20270104120000_chat_bot_dms.sql','20261230120000_chat_ic_webinar_open.sql','20261228120000_chat_club_webinar_clear.sql','20261227120000_chat_club_pick_push.sql','20261217120000_chat_admin_dm_no_accept.sql','20261216120000_chat_ic_gets_gainers_reader.sql','20261215120000_chat_feature_usage.sql','20261210120000_chat_ss_mastermind_by_hand.sql','20261208120000_chat_rob_booker_bot.sql','20261207120000_chat_stage_attendees.sql','20261206120000_chat_options_push.sql','20261205120000_chat_ic_chat_stage_copy.sql','20261204120000_chat_public_webinar_live_chat.sql','20261203120000_chat_options_alerts.sql','20261202120000_chat_club_live_chat.sql','20261201120000_chat_ic_short_sellers.sql','20261130120000_chat_public_webinar.sql','20261129120000_chat_rockwell_rooms.sql','20261127130000_chat_webinars_room.sql','20261126120000_chat_stage_broadcasts.sql','20261121130000_chat_ai_insights.sql','20261115120000_chat_club_admin_posts.sql','20261111143000_chat_whats_new_pictures.sql','20261110140000_chat_runner_watch.sql','20261110100000_chat_activity_inbox_faster.sql','20261109120000_chat_stock_club.sql','20261102180000_chat_improvement_suggestions.sql','20261102120000_chat_activity_inbox_stop_early.sql','20261101100000_chat_faq_reanswer.sql','20261031120000_chat_lb_review.sql','20261031100000_chat_faq_review.sql','20261030220000_chat_faq.sql','20261015180000_chat_room_notification_levels.sql','20261019150000_chat_activity_inbox_fast.sql','20261020130000_chat_gainers_push.sql','20261023200000_chat_whats_new_room.sql','20261029150000_chat_developers_room.sql','");
await writeFile(target,source);
try{await import(target.href);}finally{await unlink(target);}
