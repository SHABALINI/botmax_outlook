import { maxSender } from '../services/notifications.js';
import { startWorker } from '../services/worker.js';
import { Bot, MaxError } from '@maxhub/max-bot-api-client-ts';
import { z } from 'zod';
import { configuredMini } from '../auth/mini-config.js';
import { configSchema } from '../auth/oauth.js';
import { connectDatabase } from '../database/client.js';
import { linkStore } from '../database/links.js';
import { registerDemo, registerLinks } from './max.js';

import { once } from 'node:events';
import type { Server } from 'node:http';
import { createMiniApp } from '../mini-app.js';

async function run() {
  const serve = process.argv.includes('--serve-mini');
  const mini = configuredMini(process.env, process.env.PUBLIC_BASE_URL ?? '');
  if (serve && !mini) {
    console.error('Для production задайте MAX_MINI_ORIGIN, MAX_MINI_PROXY_SECRET и MAX_BOT_TOKEN.');
    process.exitCode = 1;
    return;
  }
  const token = process.env.MAX_BOT_TOKEN?.trim();
  if (!token) throw new Error('MAX_BOT_TOKEN');
  const url = z.url({ protocol: /^https$/ }).safeParse(process.env.PUBLIC_BASE_URL);
  let connected = false;
  const bot = new Bot(token, { clientOptions: {
    fetch: async (input, init) => {
      const polling = new URL(String(input)).pathname === '/updates';
      const response = await fetch(input, { ...init, signal: AbortSignal.any([
        ...init?.signal ? [init.signal] : [], AbortSignal.timeout(polling ? 90_000 : 8_000),
      ]) }).catch(error => {
        if (polling && error?.name === 'TimeoutError') throw new TypeError('Тайм-аут MAX');
        throw error;
      });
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
  const config = configSchema.safeParse(process.env);
  const miniRequested = process.argv.includes('--mini');
  const miniUsername = config.success && (miniRequested || mini)
    ? bot.botInfo.username ?? undefined : undefined;
  if (miniRequested && !miniUsername) {
    console.error('MAX: проверьте настройки Gmail и публичное имя бота.');
    process.exitCode = 1;
    return;
  }
  if (miniUsername) console.log('MAX: включена кнопка «Открыть почту». Проверьте URL в кабинете бота.');
  registerDemo(bot, url.success ? url.data : undefined, miniUsername);
  const database = config.success ? connectDatabase(config.data.DATABASE_URL) : undefined;
  const shutdown = new AbortController();
  const stop = () => {
    shutdown.abort();
    bot.stopPolling();
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
  let server: Server | undefined;
  let lock;
  let drain: (() => Promise<void>) | undefined;
  try {
    if (database && config.success) {
      lock = await database.pool.connect();
      lock.on('error', stop);
      const result = await lock.query('SELECT pg_try_advisory_lock(41200) AS acquired');
      if (!result.rows[0].acquired) throw new Error('Polling already started');
      if (serve && mini) {
        await lock.query('SELECT binding_id FROM accounts, max_launches LIMIT 0');
        server = createMiniApp(database.db, config.data, mini).listen(3002, '127.0.0.1');
        await once(server, 'listening');
        console.log('Mini App слушает порт 3002. Redirect URI для Google Cloud:');
        console.log(mini.MAX_MINI_ORIGIN + '/auth/google/callback');
      }
      registerLinks(bot, linkStore(database.db, config.data.SESSION_SECRET), miniUsername);
      drain = startWorker(database.db, config.data, shutdown.signal, maxSender(bot, miniUsername));
    } else console.warn('MAX: доступно только демо. Проверьте настройки Gmail и PostgreSQL.');
    if (shutdown.signal.aborted) return;
    console.log('MAX: запуск Long Polling, /start и /mail');
    await bot.startPolling({ allowedUpdates: ['bot_started', 'message_created'], retry: false });
    if (!shutdown.signal.aborted) throw new Error('Polling stopped');
  } finally {
    stop();
    if (server?.listening) await server[Symbol.asyncDispose]();
    await drain?.();
    lock?.release(true);
    await database?.pool.end();
  }
}

run().catch(error => {
  console.error('MAX: проверьте единственность бота, PostgreSQL, токен, сертификат и соединение.', error instanceof MaxError ? error.status : '');
  process.exitCode = 1;
});
