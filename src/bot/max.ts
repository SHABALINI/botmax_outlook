import { Bot, Keyboard, type Context } from '@maxhub/max-bot-api-client-ts';
import { demoMail } from '../demo.js';

const welcome = [
  'Привет! 👋 Я почтовый бот для студентов ВятГУ.',
  'Отправь /demo, чтобы увидеть пример уведомления о новом письме.',
  'Пока это демо. Доступа к твоей почте у меня нет.',
].join('\n\n');

export function registerDemo(bot: Bot, demoUrl?: string) {
  const greet = (ctx: Context) => ctx.reply(welcome);
  bot.on('bot_started', greet);
  bot.command('start', greet);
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
