import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const directory = join(process.cwd(), 'supabase/migrations');
const migration = '20270308120000_chat_join_code_account.sql';
const read = (file: string) => readFileSync(join(directory, file), 'utf8');
const patched = [
  'chat_shortscout_binding',
  'member_closed_session',
  'begin_chat_shortscout_renewal',
  'consume_chat_login',
];

it('tracks exactly the functions patched by the code join', () => {
  const sql = read(migration).split('do $patch$')[1];
  const names = Array.from(sql.matchAll(/\('([\w]+)\([^']*\)'\s*,\s*\$old\$/g), match => match[1]);
  expect(names.sort()).toEqual([...patched].sort());
});

it('keeps the code join when later migrations replace functions', () => {
  for (const file of readdirSync(directory)) {
    if (file <= migration || !file.endsWith('.sql')) continue;
    const sql = read(file).toLowerCase();
    for (const [, name] of sql.matchAll(/\bcreate\s+(?:or\s+replace\s+)?function\s+public\.(\w+)\s*\(/g)) {
      const message = `${file} must keep the code-join changes from 20270308120000 when replacing ${name}`;
      if (patched.includes(name)) expect(sql, message).toContain('chat_code_binding');
      if (name === 'chat_merge_linked_profile') expect(sql, message).toContain('chat_join_code_account');
    }
  }
});
