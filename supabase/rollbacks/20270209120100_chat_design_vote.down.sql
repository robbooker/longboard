-- Rollback for 20270209120100_chat_design_vote.sql (the design vote).
-- Take /design-vote out of use first (DESIGN_VOTE_OPEN false). This deletes every saved pick, every
-- prize draw entry (the email addresses), every written answer and the record of any draw: save what must be kept first.
drop table if exists public.chat_design_vote_draws;
drop function if exists public.chat_design_vote_draws_keep();
drop table if exists public.chat_design_vote_entries;
drop table if exists public.chat_design_vote_comments;
drop table if exists public.chat_design_vote_offer_clicks;
drop table if exists public.chat_design_vote_picks;
