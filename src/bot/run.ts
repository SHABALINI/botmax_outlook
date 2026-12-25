import { Bot, MaxError } from '@maxhub/max-bot-api-client-ts';
import { z } from 'zod';
import { registerDemo } from './max.js';

async function run() {
  const token = process.env.MAX_BOT_TOKEN?.trim();
  if (!token) throw new Error('MAX_BOT_TOKEN');
  const url = z.url({ protocol: /^https$/ }).safeParse(process.env.PUBLIC_BASE_URL);
  let connected = false;
  const bot = new Bot(token, { clientOptions: {
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      if (new URL(response.url).pathname === '/updates' && response.ok && !connected) {
        connected = true;
        console.log('MAX: первый успешный ответ Long Polling');
      }
      if (new URL(response.url).pathname === '/messages' && init?.method === 'POST' && response.ok) {
        console.log('MAX: ответ принят сервером');
      }
      return response;
    },
  } });
  bot.botInfo = await bot.api.getMyInfo();
  if ((await bot.api.getSubscriptions()).length) {
    console.error('MAX: уже есть webhook. Long Polling не запущен, подписки сохранены.');
    process.exitCode = 1;
    return;
  }
  registerDemo(bot, url.success ? url.data : undefined);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => bot.stopPolling());
  }
  console.log('MAX: запуск Long Polling, /start и /demo', bot.botInfo.username);
  await bot.startPolling({ allowedUpdates: ['bot_started', 'message_created'] });
}

run().catch(error => {
  console.error('MAX: проверьте токен, сертификат и соединение.', error instanceof MaxError ? error.status : '');
  process.exitCode = 1;
});
