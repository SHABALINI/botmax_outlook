import { get } from 'node:https';
import { miniConfig } from './auth/mini-config.js';

// Проверяем только собственное приложение без cookie, токена бота, initData и почты.
export async function checkMini(origin: string) {
  const base = miniConfig.shape.MAX_MINI_ORIGIN.safeParse(origin);
  if (!base.success) throw new Error('Укажите HTTPS origin без пути и порта.');
  const check = async (path: string, status: number, pattern?: string) => {
    // Повторяем только сетевой сбой конкретного запроса. Не следуем за редиректами.
    const probe = () => new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      get(base.data + path, {
        signal: AbortSignal.timeout(25000), headers: { 'Cache-Control': 'no-cache' },
      }, response => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', chunk => {
          if (pattern && body.length < 256000) body += chunk;
        });
        response.once('error', reject);
        response.once('end', () => resolve({ status: response.statusCode, body }));
      }).once('error', reject);
    });
    const response = await probe().catch(probe).catch(() => {
      throw new Error('Нет ответа по HTTPS для ' + path);
    });
    if (response.status !== status || (pattern && !response.body.includes(pattern))) {
      throw new Error('Проверка не пройдена для ' + path + ' (HTTP ' + response.status + ')');
    }
  };
  await check('/', 200, 'data-mode="max"');
  await Promise.all([
    check('/assets/mail.js', 200, '/api/auth/gmail'),
    check('/assets/mail.css', 200, '.masthead'),
    check('/api/messages', 401),
    check('/api/auth/status', 401),
    check('/connect/google', 400),
    check('/auth/google/callback?error=access_denied', 400),
    check('/mail', 404),
    check('/auth/google', 404),
    check('/health', 404),
  ]);
}

if (import.meta.main) {
  try {
    await checkMini(process.argv[2] ?? process.env.MAX_MINI_ORIGIN ?? '');
    console.log('HTTPS работает. Интерфейс MAX доступен, почта без сессии и локальные маршруты закрыты.');
  } catch (error) {
    console.error(error instanceof Error && error.constructor === Error ? error.message :
      'Нет ответа по HTTPS. Проверьте домен, сертификат и соединение.');
    process.exitCode = 1;
  }
}
