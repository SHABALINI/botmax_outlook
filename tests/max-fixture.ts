import { createHmac, randomUUID } from 'node:crypto';

// Имитация MAX Bridge. Только синтетический ключ и подписанные тестовые параметры.
export const fakeBotToken = 'synthetic-max-application';
export function signLaunch(id = '1', overrides: Record<string, string | undefined> = {}) {
  const params = new URLSearchParams();
  const fields = { user: '{"id":' + id + ',"first_name":"А + B & %20 ="}',
    query_id: randomUUID(), auth_date: String(Math.floor(Date.now() / 1000)), ...overrides };
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) params.set(key, value);
  const data = Array.from(params, ([k, v]) => k + '=' + v).sort().join('\n');
  const key = createHmac('sha256', 'WebAppData').update(fakeBotToken).digest();
  params.set('hash', createHmac('sha256', key).update(data).digest('hex'));
  return params.toString();
}
