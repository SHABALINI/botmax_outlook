import { LinkError, type linkStore } from '../database/links.js';
import { Bot, Keyboard, type Context } from '@maxhub/max-bot-api-client-ts';
import { demoMail } from '../demo.js';

export function mailButton(username?: string) {
  if (!username) return {};
  return { attachments: [Keyboard.inlineKeyboard([[Keyboard.button.openApp('Открыть почту', username)]])] };
}

export function registerDemo(bot: Bot, demoUrl?: string, miniUsername?: string) {
  const welcome = [
    'Привет! Я почтовый ассистент ВятГУ.',
    miniUsername ? 'Нажмите «Открыть почту», чтобы посмотреть письма и категории.' :
      'Откройте http://localhost:3000/mail в обычном браузере на компьютере с сервером.',
    '/connect — подключить Gmail в личном чате. Подтверждайте только свой запрос.',
    '/status — проверить связь и уведомления.',
    '/mail — открыть почту.',
    '/unlink — отключить уведомления и отвязать MAX.',
  ].join('\n\n');
  const greet = (ctx: Context) => ctx.reply(welcome, { disable_link_preview: true, ...mailButton(miniUsername) });
  bot.on('bot_started', greet);
  bot.command('start', greet);
  bot.command('mail', ctx => {
    if (ctx.message.recipient.chat_type === 'dialog') return greet(ctx);
  });
  bot.command('demo', ctx => {
    const text = [
      '📨 Новое письмо · ДЕМО',
      '',
      'От: ' + demoMail.sender,
      'Тема: ' + demoMail.subject,
      'Категория: ' + demoMail.category,
      '',
      demoMail.body,
    ].join('\n');
    if (!demoUrl) return ctx.reply(text);
    const link = Keyboard.button.link('Открыть тестовое письмо', demoUrl);
    return ctx.reply(text, { attachments: [Keyboard.inlineKeyboard([[link]])] });
  });
  bot.catch(() => console.error('MAX: не удалось обработать событие'));
}

export function registerLinks(bot: Bot, links: Omit<ReturnType<typeof linkStore>, 'beginMini' | 'finishMini'>, miniUsername?: string) {
  for (const command of ['connect', 'status', 'unlink']) {
    bot.command(command, async ctx => {
      const { sender, recipient } = ctx.message;
      if (recipient.chat_type !== 'dialog' || !sender || sender.is_bot ||
        !Number.isSafeInteger(sender.user_id) || sender.user_id <= 0) return;
      const maxId = String(sender.user_id);
      let text: string;
      try {
        if (command === 'connect') {
          if (miniUsername) {
            return ctx.reply('Нажмите «Открыть почту» → «Подключить Gmail». Войдите в Google во внешнем браузере и введите код в мини-приложении. Никому не отправляйте код.', mailButton(miniUsername));
          }
          const code = await links.issue(maxId);
          text = [
            'Ваш ID MAX — ' + maxId, 'Код на 5 минут', code,
            'На компьютере с сервером откройте /mail в обычном браузере и войдите в Gmail. Введите код и сверьте ID.',
            'Привязка также разрешит читать вашу Gmail и исправлять категории в Mini App этого бота из вашего MAX.',
            'Никому не передавайте код. После подтверждения сюда придут отправитель, тема, категория и время новых писем.',
          ].join('\n');
        } else if (command === 'unlink') {
          await links.unlink(maxId);
          text = 'Привязка и запросы отменены. Доступ Google сохранён.';
        } else text = await links.status(maxId);
      } catch (error) {
        text = error instanceof LinkError ? error.message : 'Не удалось выполнить команду. Попробуйте позже.';
      }
      await ctx.reply(text, { disable_link_preview: true });
    });
  }
}
