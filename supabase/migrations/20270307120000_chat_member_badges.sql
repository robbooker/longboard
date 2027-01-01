set local lock_timeout = '5s';
-- The directory's identity branches join profiles on this expression.
create index chat_badge_profile_email on public.profiles (lower(btrim(email)));

create function public.chat_member_badges(p_member_ids uuid[])
returns table(member_id uuid, badges text[])
language sql stable security definer set search_path='' as $$
 with members as materialized (
   select m.id, m.user_id, exists(select from public.chat_bot_accounts b where b.account_id=m.user_id) bot
   from public.longboard_chat_members m
   where cardinality(p_member_ids)<=200 and m.id=any(p_member_ids)
 ), people as materialized (
   select m.id, p.id person_id from members m
   join public.member_people p on p.chat_account_id=m.user_id where not m.bot
   union
   -- Longboard sign-in uses the profile id as the chat user id.
   select m.id, p.id from members m join public.profiles pr on pr.id=m.user_id
   join public.member_people p on p.email=lower(btrim(pr.email)) where not m.bot
   union
   -- A member who only has ShortScout is joined to the directory by the ShortScout id.
   select m.id, p.id from members m
   join public.chat_provider_identities i on i.account_id=m.user_id and i.provider='shortscout'
   join public.member_people p on p.shortscout_id=i.subject where not m.bot
 ), products as (
   -- Keep the person filter inside the view's grouping, including both identity branches.
   select p.id, array_agg(distinct d.product_key) keys from people p
   cross join lateral (select product_key from public.member_directory_products
                       where person_id=p.person_id offset 0) d
   group by p.id
 ), levels as (
   select m.id, m.bot, array(
     select k from (values (1,'ss-mastermind','mastermind'),(2,'longboard-boardroom','boardroom'),
       (3,'bsc-inner-circle','inner'),(4,'ic','ic'),(5,'rockwell','rockwell'),(6,'booker-stock-club','club'))
       as v(rank,product,k) where product=any(p.keys) order by rank
   ) keys from members m left join products p using(id)
 )
 select l.id, case when bot then array['bot'] else l.keys
   || case when 'club'=any(l.keys) and exists (
     select from people p join public.member_purchases s on s.person_id=p.person_id
     where p.id=l.id and s.product_key='booker-stock-club' and s.livemode
       -- A failed card or a small refund does not undo having joined; a full refund does.
       and not s.refunded and s.status in ('paid','active','trialing','past_due','canceled')
       and s.created_at < timestamptz '2027-01-01 00:00 America/Chicago'
   ) then array['founding'] else '{}'::text[] end
   || case when cardinality(l.keys)>=3 then array['triple'] else '{}'::text[] end
 end from levels l
$$;
revoke all on function public.chat_member_badges(uuid[]) from public,anon,authenticated;
grant execute on function public.chat_member_badges(uuid[]) to service_role;
