import { miniConfig } from './auth/mini-config.js';

// Проверяем только собственное приложение без cookie, токена бота, initData и почты.
export async function checkMini(origin: string) {
  const base = miniConfig.shape.MAX_MINI_ORIGIN.safeParse(origin);
  if (!base.success) throw new Error('Укажите HTTPS origin без пути и порта.');
  const check = async (path: string, status: number, pattern?: string) => {
    const response = await fetch(base.data + path, {
      redirect: 'manual', signal: AbortSignal.timeout(20000),
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (response.status !== status || (pattern && !(await response.text()).includes(pattern))) {
      throw new Error('Проверка не пройдена для ' + path + ' (HTTP ' + response.status + ')');
    }
    if (!response.bodyUsed) await response.body?.cancel();
  };
  await check('/', 200, 'data-mode="max"');
  await Promise.all([
    check('/assets/mail.js', 200, '/api/auth/max'),
    check('/assets/mail.css', 200, '.masthead'),
    check('/api/messages', 401),
    check('/api/auth/status', 401),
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
