-- In-app toast notification preferences; no row means the defaults.
create table public.chat_toast_preferences (
 account_id uuid primary key references public.chat_accounts(id) on delete cascade,
 mentions boolean not null default false,
 webinar boolean not null default true,
 updated_at timestamptz not null default now()
);
alter table public.chat_toast_preferences enable row level security;
revoke all on public.chat_toast_preferences from public,anon,authenticated;
grant all on public.chat_toast_preferences to service_role;
