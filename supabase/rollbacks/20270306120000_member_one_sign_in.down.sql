-- Roll back 20270308120000_chat_join_code_account first.
drop function public.member_open_provider_session(text,jsonb,text), public.member_closed_session(text,text[],jsonb,text);
alter table public.member_login_codes drop column choice_hash, drop column choice_offers;
alter table public.member_people drop column shortscout_id;
