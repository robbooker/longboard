-- Puts the words of 20270215120000_chat_your_bot_words.sql back.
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
    after_text := replace(after_text, '''My Bot''', '''My AI''');
    after_text := replace(after_text, 'You paused this bot in the Booker App.', 'You paused this AI in the Booker App.');
    after_text := replace(after_text, 'This bot is paused.', 'This AI is paused.');
    after_text := replace(after_text, 'Send a new message to your bot.', 'Send a new message to your AI.');
    after_text := replace(after_text, 'Choose another name for your bot.', 'Choose another name for your AI.');
    after_text := replace(after_text, 'in Your Bot settings', 'in Your AI settings');
    if after_text <> before_text then
      execute after_text;
    end if;
  end loop;
end $$;

-- Names stay: a bot may have been called My Bot by its owner.
