-- #544: Admins can attach CSV files (.csv, text/csv) in direct messages and in rooms.
-- They go through the same quarantine -> malware scan -> clean copy pipeline as PDFs and HTML,
-- and the app serves them only as forced downloads from /api/chat/attachments/<id> (never inline
-- and never as signed storage links). Non-admins and bots are refused here as well as in the app.
-- Rollback: supabase/rollbacks/20261129130000_chat_admin_csv_files.down.sql

set lock_timeout = '5s';

do $$
begin
 if (select md5(pg_get_constraintdef(oid)) from pg_constraint where conrelid='public.chat_attachments'::regclass and conname='chat_attachments_mime_type_check')
  is distinct from md5($c$CHECK ((mime_type = ANY (ARRAY['application/pdf'::text, 'image/jpeg'::text, 'image/png'::text, 'image/gif'::text, 'audio/wav'::text, 'text/html'::text])))$c$)
 then raise exception 'chat_attachments_mime_type_check is not the expected definition: read it and add text/csv by hand'; end if;
end $$;

alter table public.chat_attachments drop constraint chat_attachments_mime_type_check;
alter table public.chat_attachments add constraint chat_attachments_mime_type_check
 check(mime_type in ('application/pdf','image/jpeg','image/png','image/gif','audio/wav','text/html','text/csv')) not valid;
alter table public.chat_attachments validate constraint chat_attachments_mime_type_check;

-- Only a chat admin (never a regular member or a bot account) may create or keep a CSV attachment.
create or replace function public.enforce_chat_csv_attachment_admin() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if new.mime_type='text/csv' and not (
  new.member_id is not null
  and exists(
   select 1 from public.longboard_chat_members m
   join public.chat_accounts a on a.id=m.user_id
   join public.profiles p on p.id=a.longboard_user_id
   where m.id=new.member_id and p.role='admin'
    and not exists(select 1 from public.chat_bot_accounts b where b.account_id=a.id)
  )
 ) then raise exception 'csv_admin_only'; end if;
 return new;
end $$;
revoke all on function public.enforce_chat_csv_attachment_admin() from public,anon,authenticated;
grant execute on function public.enforce_chat_csv_attachment_admin() to service_role;

drop trigger if exists chat_attachment_csv_admin_only on public.chat_attachments;
create trigger chat_attachment_csv_admin_only
 before insert or update of mime_type, member_id on public.chat_attachments
 for each row execute function public.enforce_chat_csv_attachment_admin();

update storage.buckets set allowed_mime_types=array_append(allowed_mime_types,'text/csv')
 where id='chat-attachments' and not ('text/csv'=any(allowed_mime_types));
