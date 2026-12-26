-- Rollback for 20270210120100_chat_goal_grids.sql: the Goal Grid's two tables and its tips counter
-- removed. Every member's saved grid goes with them, so take a copy of chat_goal_grids first if
-- the grids should be kept. With the tables gone /chat/goal-grid still opens, says the grid cannot
-- be saved, and Tips answer "not available".
begin;
set local lock_timeout = '5s';

drop function if exists public.chat_goal_grid_tips_consume(uuid,integer,integer,integer);
drop table if exists public.chat_goal_grid_tip_usage;
drop table if exists public.chat_goal_grids;

commit;
