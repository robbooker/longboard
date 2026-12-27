-- "Your AI" is called "Your Bot" in the app (Rob, 2026-12-27). Only words change here: the name a
-- bot gets when its owner has not chosen one, and the sentences these functions answer with.
do $$
declare
  name text;
  before_text text;
  after_text text;
begin
  foreach name in array array[
    'public.chat_ai_connection_settings(uuid,boolean,boolean,boolean,jsonb)',
    'public.chat_ai_room_call(text,boolean,text,jsonb)',
    'public.chat_ai_private_before_replies(uuid,boolean,boolean,boolean,jsonb)',
    'public.chat_ai_publish(uuid,uuid,text,boolean,uuid,boolean)',
    'public.chat_ai_call(text,boolean,text,jsonb)'
  ] loop
    -- Test databases that stop before the replies migration do not have all of these.
    continue when to_regprocedure(name) is null;
    before_text := pg_get_functiondef(to_regprocedure(name));
    after_text := before_text;
    after_text := replace(after_text, '''My AI''', '''My Bot''');
    after_text := replace(after_text, 'You paused this AI in the Booker App.', 'You paused this bot in the Booker App.');
    after_text := replace(after_text, 'This AI is paused.', 'This bot is paused.');
    after_text := replace(after_text, 'Send a new message to your AI.', 'Send a new message to your bot.');
    after_text := replace(after_text, 'Choose another name for your AI.', 'Choose another name for your bot.');
    after_text := replace(after_text, 'in Your AI settings', 'in Your Bot settings');
    if after_text <> before_text then
      execute after_text;
    end if;
  end loop;
end $$;

-- A bot still on the old default name follows. A name its owner chose is left alone.
update public.chat_agents set name = 'My Bot' where kind = 'personal' and name = 'My AI';
