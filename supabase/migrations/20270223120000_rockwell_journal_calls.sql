begin;
set local lock_timeout='5s';
-- Calls sold against shares the journal holds. A call is a trade of its own: its premium is kept when it
-- expires, is bought back, or takes the shares (called). Then the shares are sold at the strike and point to it.
alter table public.rockwell_journal_trades
 add column side text not null default 'put' check(side in ('put','call')),
 add column called_by bigint references public.rockwell_journal_trades(id),
 drop constraint rockwell_journal_trades_status_check,
 add constraint rockwell_journal_trades_status_check check(status in ('planned','open','expired','assigned','closed','called')),
 drop constraint rockwell_journal_trades_check1,
 add constraint rockwell_journal_trades_check1 check ((status='closed' and close_price is not null and closed_at is not null and closed_at>=meeting_date and put_exit_price is null)
    or (status<>'closed' and close_price is null and close_notes is null and
        ((put_exit_price is null and closed_at is null and status<>'called') or
         (status='called' and put_exit_price is null and closed_at is not null and closed_at between meeting_date and expiration) or
         (status='expired' and put_exit_price is not null and closed_at is not null and closed_at between meeting_date and expiration)))),
 add constraint rockwell_journal_trades_side_status check(case side when 'put' then status<>'called' else status not in ('assigned','closed') end),
 add constraint rockwell_journal_trades_called_by_closed check(called_by is null or status='closed');
create index rockwell_called on public.rockwell_journal_trades(called_by) where called_by is not null;

-- Every open call has its shares by the day it expires: no call without them, and no shares sold from under
-- one. Shares assigned by hand may have come before their put's expiration date.
create function public.rockwell_journal_covered(stocks text[])
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
begin
 if exists(select 1 from public.rockwell_journal_trades c where deleted_at is null and symbol=any(stocks) and side='call' and status in ('planned','open')
   and (select sum(contracts) from public.rockwell_journal_trades where deleted_at is null and symbol=c.symbol
          and side='call' and status in ('planned','open') and expiration<=c.expiration)
     > (select coalesce(sum(contracts),0) from public.rockwell_journal_trades where deleted_at is null and symbol=c.symbol
          and status='assigned' and (expiration<=c.expiration or settlement_source='manual'))) then
   raise exception 'journal_uncovered' using errcode='23514';
 end if;
end $$;
revoke all on function public.rockwell_journal_covered(text[]) from public, anon, authenticated;

create or replace function public.change_rockwell_journal(actor_id text, command jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
 op text := command->>'action';
 item jsonb;
 old_row public.rockwell_journal_trades;
 changed public.rockwell_journal_trades;
 fields public.rockwell_journal_trades;
 meeting public.rockwell_journal_meetings;
 prior jsonb;
 today date := (now() at time zone 'America/New_York')::date;
 ids jsonb := '[]';
 lot public.rockwell_journal_trades;
 rest public.rockwell_journal_trades;
 need int;
 outcome text;
 stocks text[] := '{}';
begin
 if op='recording' then
   perform pg_advisory_xact_lock(hashtext('journal:'||(command->>'meeting_date')));
   select * into meeting from public.rockwell_journal_meetings where meeting_date=(command->>'meeting_date')::date for update;
   if meeting.updated_at is distinct from (command->>'updated_at')::timestamptz then raise exception 'journal_conflict'; end if;
   prior:=to_jsonb(meeting);
   insert into public.rockwell_journal_meetings(meeting_date,recording_url)
     values ((command->>'meeting_date')::date,command->>'recording_url')
     on conflict(meeting_date) do update set recording_url=excluded.recording_url,updated_at=clock_timestamp()
     returning * into meeting;
   insert into public.rockwell_journal_log(actor,action,before_row,after_row) values(actor_id,op,prior,to_jsonb(meeting));
   return '[]';
 end if;
 -- One change at a time, so two calls cannot be written against the same shares.
 perform pg_advisory_xact_lock(hashtext('rockwell_journal'));
 if op in ('add','edit') then
   fields:=jsonb_populate_record(null::public.rockwell_journal_trades,command->'fields');
   if op='add' then fields.side:=coalesce(fields.side,'put'); end if;
   stocks:=array[fields.symbol];
 end if;
 if op='add' then
   insert into public.rockwell_journal_trades(side,meeting_date,symbol,company,strike,expiration,premium,contracts,earnings_trade,roi_percent,notes,raw_transcript,client_key)
   values(fields.side,fields.meeting_date,fields.symbol,fields.company,fields.strike,fields.expiration,fields.premium,fields.contracts,fields.earnings_trade,fields.roi_percent,fields.notes,command->>'words',(command->>'key')::uuid)
   on conflict(client_key) do nothing returning * into changed;
   if not found then
     select * into changed from public.rockwell_journal_trades where client_key=(command->>'key')::uuid;
     if (changed.side,changed.symbol,changed.meeting_date,changed.strike,changed.expiration,changed.premium,changed.contracts,changed.earnings_trade,changed.roi_percent,changed.notes)
       is not distinct from (fields.side,fields.symbol,fields.meeting_date,fields.strike,fields.expiration,fields.premium,fields.contracts,fields.earnings_trade,fields.roi_percent,fields.notes) then
       return jsonb_build_array(jsonb_build_object('id',changed.id,'version',changed.version,'retry',true));
     end if;
     -- The first save arrived but its answer didn't, and the trade was corrected before saving again.
     op:='edit';
     command:=command||jsonb_build_object('rows',jsonb_build_array(jsonb_build_object('id',changed.id,'version',1)));
   else
     insert into public.rockwell_journal_log(actor,action,trade_id,after_row) values(actor_id,op,changed.id,to_jsonb(changed));
     perform public.rockwell_journal_covered(stocks);
     return jsonb_build_array(jsonb_build_object('id',changed.id,'version',changed.version));
   end if;
 end if;
 if (op in ('sell','buyback','called') and (command->>'date')::date>today) then
   raise exception 'journal_date' using errcode='23514';
 end if;
 -- An exception rolls back even the first lots of a multi-lot sale.
 for item in select value from jsonb_array_elements(command->'rows') order by (value->>'id')::bigint loop
   select * into old_row from public.rockwell_journal_trades where id=(item->>'id')::bigint for update;
   if not found or old_row.version is distinct from (item->>'version')::int
      or (old_row.deleted_at is not null) <> (op='undo') then raise exception 'journal_conflict'; end if;
   changed:=old_row;
   stocks:=stocks||old_row.symbol;
   -- A call goes by its own rule, whoever settles it.
   outcome:=case when old_row.side='put' then command->>'status' when (command->>'price')::numeric>old_row.strike then 'called' else 'expired' end;
   if op='edit' then fields.side:=coalesce(fields.side,old_row.side); end if;
   -- A call and the shares it took are one result. They are undone together, on the call.
   if (old_row.called_by is not null and op in ('remove','reopen')) or (old_row.status='called' and op='remove')
     or (op='edit' and (
       (fields.side<>old_row.side and old_row.status not in ('planned','open'))
       or ((old_row.called_by is not null or old_row.status='called') and (fields.symbol,fields.contracts,fields.expiration) is distinct from (old_row.symbol,old_row.contracts,old_row.expiration))
       or (old_row.status='called' and fields.strike<>old_row.strike))) then
     raise exception 'journal_undo' using errcode='23514';
   end if;
   if op='edit' then
     if (fields.symbol,fields.meeting_date) is distinct from (old_row.symbol,old_row.meeting_date) then
       changed.chart_at:=null; changed.chart_bars:=null;
     end if;
     if fields.symbol<>old_row.symbol then changed.company:=null; end if;
     -- The closing price decided this one, so it decides again. A new date waits for its own close.
     if old_row.settlement_source='expiration_close' and old_row.status in ('expired','assigned') then
       if (fields.symbol,fields.expiration) is distinct from (old_row.symbol,old_row.expiration)
         or (old_row.side='call' and old_row.profit_locked_price>fields.strike) then
         changed.status:='open'; changed.settlement_source:=null; changed.profit_locked_price:=null; changed.profit_locked_at:=null;
       elsif old_row.side='put' and fields.strike<>old_row.strike and old_row.profit_locked_price is not null then
         changed.status:=case when old_row.profit_locked_price>fields.strike then 'expired' else 'assigned' end;
       end if;
     end if;
     if (fields.premium,fields.contracts,changed.status) is distinct from (old_row.premium,old_row.contracts,old_row.status)
       or (old_row.status='closed' and fields.strike<>old_row.strike) then
       changed.locked_profit:=null;
     end if;
     changed.side:=fields.side; changed.meeting_date:=fields.meeting_date; changed.symbol:=fields.symbol;
     changed.strike:=fields.strike; changed.expiration:=fields.expiration; changed.premium:=fields.premium;
     changed.contracts:=fields.contracts; changed.earnings_trade:=fields.earnings_trade;
     changed.roi_percent:=fields.roi_percent; changed.notes:=fields.notes;
   elsif op='remove' then changed.deleted_at:=now();
   elsif op='undo' then changed.deleted_at:=null;
   elsif op='reopen' and old_row.status='closed' then
     changed.status:='assigned'; changed.closed_at:=null; changed.close_price:=null; changed.close_notes:=null; changed.locked_profit:=null;
   elsif op='reopen' and old_row.status in ('expired','assigned','called') then
     changed.status:='open'; changed.settlement_source:=null; changed.profit_locked_price:=null; changed.profit_locked_at:=null;
     changed.put_exit_price:=null; changed.closed_at:=null; changed.locked_profit:=null;
     -- The shares it took come back.
     for lot in select * from public.rockwell_journal_trades where called_by=old_row.id order by id for update loop
       update public.rockwell_journal_trades set status='assigned',closed_at=null,close_price=null,close_notes=null,called_by=null,
         version=lot.version+1,updated_at=now() where id=lot.id returning * into rest;
       insert into public.rockwell_journal_log(actor,action,trade_id,before_row,after_row) values(actor_id,op,lot.id,to_jsonb(lot),to_jsonb(rest));
     end loop;
   elsif op='expired' and old_row.expiration>today then
     raise exception 'journal_date' using errcode='23514';
   elsif op='sell' and old_row.status='assigned' then
     -- Only an assignment entered by hand can have come before the expiration date.
     if (command->>'date')::date<old_row.expiration and old_row.settlement_source is distinct from 'manual' then
       raise exception 'journal_early' using errcode='23514';
     end if;
     changed.status:='closed'; changed.closed_at:=(command->>'date')::date;
     changed.close_price:=(command->>'price')::numeric; changed.close_notes:=command->>'notes';
   elsif (op='called' or (op='settle' and outcome='called')) and old_row.side='call'
     and old_row.status in ('planned','open') and old_row.settlement_source is null then
     changed.status:='called';
     changed.settlement_source:=case when op='settle' then 'expiration_close' else 'manual' end;
     changed.closed_at:=case when op='settle' then old_row.expiration else (command->>'date')::date end;
     if op='settle' then changed.profit_locked_price:=(command->>'price')::numeric; changed.profit_locked_at:=now(); end if;
     -- The oldest shares go first, sold at the strike. A lot larger than the call is split and the rest stays, in its place.
     need:=old_row.contracts;
     for lot in select * from public.rockwell_journal_trades where deleted_at is null and symbol=old_row.symbol and status='assigned'
       and (expiration<=changed.closed_at or settlement_source='manual') order by expiration,created_at,id for update loop
       exit when need=0;
       if lot.contracts>need then
         rest:=lot;
         rest.id:=nextval(pg_get_serial_sequence('public.rockwell_journal_trades','id'));
         rest.contracts:=lot.contracts-need; rest.client_key:=null; rest.version:=1; rest.updated_at:=now();
         insert into public.rockwell_journal_trades select rest.*;
         insert into public.rockwell_journal_log(actor,action,trade_id,after_row) values(actor_id,'split',rest.id,to_jsonb(rest));
       end if;
       update public.rockwell_journal_trades set status='closed',contracts=least(lot.contracts,need),closed_at=changed.closed_at,
         close_price=old_row.strike,called_by=old_row.id,version=lot.version+1,updated_at=now() where id=lot.id returning * into rest;
       insert into public.rockwell_journal_log(actor,action,trade_id,before_row,after_row) values(actor_id,'called',lot.id,to_jsonb(lot),to_jsonb(rest));
       need:=need-rest.contracts;
     end loop;
     if need>0 then raise exception 'journal_uncovered' using errcode='23514'; end if;
   elsif op in ('assigned','expired','buyback','settle') and old_row.status in ('planned','open') and old_row.settlement_source is null then
     changed.settlement_source:=case when op='settle' then 'expiration_close' else 'manual' end;
     changed.status:=case when op='settle' then outcome when op='buyback' then 'expired' else op end;
     if op='buyback' then
       changed.put_exit_price:=(command->>'price')::numeric;
       changed.closed_at:=(command->>'date')::date;
     end if;
     if op='settle' then changed.profit_locked_price:=(command->>'price')::numeric; changed.profit_locked_at:=now(); end if;
   elsif op='chart' and old_row.chart_bars is null then
     changed.chart_bars:=command->'bars'; changed.chart_at:=now();
   else raise exception 'journal_conflict';
   end if;
   update public.rockwell_journal_trades set
    side=changed.side,meeting_date=changed.meeting_date,symbol=changed.symbol,company=changed.company,strike=changed.strike,
    expiration=changed.expiration,premium=changed.premium,contracts=changed.contracts,
    earnings_trade=changed.earnings_trade,roi_percent=changed.roi_percent,notes=changed.notes,
    deleted_at=changed.deleted_at,status=changed.status,closed_at=changed.closed_at,
    close_price=changed.close_price,close_notes=changed.close_notes,put_exit_price=changed.put_exit_price,
    settlement_source=changed.settlement_source,profit_locked_price=changed.profit_locked_price,
    profit_locked_at=changed.profit_locked_at,locked_profit=changed.locked_profit,chart_at=changed.chart_at,chart_bars=changed.chart_bars,
    version=old_row.version+case when op='chart' then 0 else 1 end,updated_at=now()
   where id=old_row.id returning * into changed;
   insert into public.rockwell_journal_log(actor,action,trade_id,before_row,after_row)
    values(actor_id,op,changed.id,to_jsonb(old_row),to_jsonb(changed));
   ids:=ids||jsonb_build_array(jsonb_build_object('id',changed.id,'version',changed.version));
 end loop;
 if op<>'chart' then perform public.rockwell_journal_covered(stocks); end if;
 return ids;
end $$;
commit;
