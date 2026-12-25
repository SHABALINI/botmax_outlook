import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Bot, Context } from '@maxhub/max-bot-api-client-ts';
import type { Update } from '@maxhub/max-bot-api-client-ts/types';
import { registerDemo } from '../src/bot/max.js';
import { createDemoApp } from '../src/public-demo.js';
import { demoMail } from '../src/demo.js';

test('MAX SDK: синтетические события и имитация отправки без сети', async () => {
  const bot = new Bot('test');
  registerDemo(bot, 'https://example.invalid/');
  const replies: unknown[][] = [];
  const send = async (update: Update) => {
    const ctx = new Context(update, bot.api);
    ctx.reply = async (...args) => {
      replies.push(args);
      return message;
    };
    await bot.middleware()(ctx, async () => {});
  };
  const message = {
    recipient: { chat_id: 1, chat_type: 'dialog' as const, user_id: 2, post_id: null },
    body: { mid: 'm', seq: 1, text: '/start' }, timestamp: 1,
  };
  await send({ update_type: 'bot_started', timestamp: 1, chat_id: 1,
    user: { user_id: 2, name: 'test', first_name: 'test', username: null, is_bot: false, last_activity_time: 1 } });
  for (const text of ['/start', '/demo', '/demo2', 'hello']) {
    message.body.text = text;
    await send({ update_type: 'message_created', message, timestamp: 1 });
  }
  assert.equal(replies.length, 3);
  assert.match(String(replies[0]?.[0]), /Привет.*|привет/);
  assert.deepEqual(replies[0], replies[1]);
  assert.match(String(replies[2]?.[0]), /ДЕМО/);
  assert.ok(String(replies[2]?.[0]).includes(demoMail.subject));
  assert.ok(JSON.stringify(replies[2]?.[1]).includes('https://example.invalid/'));
});

test('Публичный порт отдаёт только демо и CSS', async () => {
  await using server = createDemoApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port;
  assert.ok((await (await fetch(url)).text()).includes(demoMail.subject));
  assert.equal((await fetch(url + '/demo.css')).status, 200);
  for (const path of ['/mail', '/api/account', '/api/messages', '/auth/google', '/.env', '/health', '/src/server.ts', '/auth/google/callback']) {
    assert.equal((await fetch(url + path)).status, 404);
  }
});
