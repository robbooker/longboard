alter table public.chat_gainers_facts
  add column if not exists shares_outstanding numeric,
  add column if not exists shares_checked_at timestamptz;
