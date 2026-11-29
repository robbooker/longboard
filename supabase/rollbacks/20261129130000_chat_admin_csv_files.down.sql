-- Rollback for 20261129130000_chat_admin_csv_files.sql (#544).
-- CSV files must go first or the narrower type check cannot be added back. Deleting the rows
-- queues their stored objects for cleanup (chat_attachment_cleanup_delete trigger); messages
-- that pointed at them simply stop listing those files.

set lock_timeout = '5s';

delete from public.chat_attachments where mime_type='text/csv';
drop trigger if exists chat_attachment_csv_admin_only on public.chat_attachments;
drop function if exists public.enforce_chat_csv_attachment_admin();
alter table public.chat_attachments drop constraint chat_attachments_mime_type_check;
alter table public.chat_attachments add constraint chat_attachments_mime_type_check
 check(mime_type in ('application/pdf','image/jpeg','image/png','image/gif','audio/wav','text/html')) not valid;
alter table public.chat_attachments validate constraint chat_attachments_mime_type_check;
update storage.buckets set allowed_mime_types=array_remove(allowed_mime_types,'text/csv')
 where id='chat-attachments';
