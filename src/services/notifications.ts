import { MaxError, type Bot } from '@maxhub/max-bot-api-client-ts';
import { and, eq, isNull, lte, or } from 'drizzle-orm';
import { setTimeout as delay } from 'node:timers/promises';
import type { Database } from '../database/links.js';
import { accounts, messages, users } from '../database/schema.js';
import { categoryColumns } from '../database/message-categories.js';
import { categoryFields, categoryNames } from './classification.js';
import { mailButton } from '../bot/max.js';
import { active } from './sync.js';

type Notification = Pick<typeof messages.$inferSelect, 'sender' | 'subject' | 'receivedAt' | 'category' | 'categoryOverride'>;
export type Send = (id: number, text: string) => Promise<void>;
const moscow = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Moscow' });

function line(value: string, fallback: string, limit: number) {
  const clean = value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
    .replace(/(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\])\S*/gi, '[локальный адрес]').trim();
  const chars = Array.from(clean);
  return chars.length > limit ? chars.slice(0, limit).join('') + '…' : clean || fallback;
}

export function notification(mail: Notification) {
  return [
    'Новое письмо',
    'От: ' + line(mail.sender, 'Неизвестный отправитель', 200),
    'Тема: ' + line(mail.subject, '(Без темы)', 400),
    'Категория: ' + categoryNames[categoryFields(mail).category],
    'Время: ' + moscow.format(mail.receivedAt) + ' МСК',
  ].join('\n');
}

export function maxSender(bot: Bot, miniUsername?: string): Send {
  return async (id, text) => {
    const message = await bot.api.sendMessageToUser(id, text, {
      ...mailButton(miniUsername), disable_link_preview: true, signal: AbortSignal.timeout(8000),
    });
    if (!message?.body?.mid) throw new Error('Нет подтверждения MAX');
  };
}

export function deliverOne(db: Database, send: Send, signal: AbortSignal) {
  return db.transaction(async tx => {
    // Блокировка связи до ответа MAX сериализует отправку с паузой, отвязкой и удалением.
    const [job] = await tx.select({ id: messages.id, recipient: users.maxId, attempts: messages.deliveryAttempts,
      sender: messages.sender, subject: messages.subject, receivedAt: messages.receivedAt, ...categoryColumns }).from(messages)
      .innerJoin(accounts, eq(messages.accountId, accounts.id)).innerJoin(users, eq(accounts.userId, users.id))
      .where(and(active, eq(messages.notifyPending, true), isNull(messages.notifiedAt),
        or(isNull(messages.retryAt), lte(messages.retryAt, new Date()))))
      .orderBy(messages.receivedAt, messages.id).limit(1).for('update', { skipLocked: true });
    if (!job || signal.aborted) return 'empty';
    const recipient = Number(job.recipient);
    const attempts = job.attempts + 1;
    try {
      if (!Number.isSafeInteger(recipient) || recipient <= 0 || String(recipient) !== job.recipient) {
        throw new MaxError(400, { code: 'invalid', message: 'Недопустимый получатель' });
      }
      await send(recipient, notification(job));
    } catch (error) {
      const status = error instanceof MaxError ? error.status : 0;
      const temporary = !status || status === 408 || status === 429 || status >= 500;
      const retry = temporary && attempts < 5;
      const wait = (status === 429 ? 60_000 : 20_000) * 2 ** (attempts - 1);
      await tx.update(messages).set({ notifyPending: retry, deliveryAttempts: attempts,
        retryAt: retry ? new Date(Date.now() + wait) : null }).where(eq(messages.id, job.id));
      if (!retry) console.warn('MAX: доставка прекращена после ошибки', status);
      return status === 429 ? 'limited' : 'failed';
    }
    await tx.update(messages).set({ notifyPending: false, notifiedAt: new Date(), deliveryAttempts: attempts,
      retryAt: null }).where(eq(messages.id, job.id));
    return 'sent';
  });
}

export async function deliver(db: Database, send: Send, signal: AbortSignal) {
  while (!signal.aborted) {
    let wait = 2000;
    try {
      const result = await deliverOne(db, send, signal);
      if (result === 'limited') wait = 60_000;
      else if (result !== 'empty') wait = 150;
    } catch {
      console.warn('MAX: не удалось обработать очередь');
      wait = 10_000;
    }
    await delay(wait, undefined, { signal }).catch(() => {});
  }
}
