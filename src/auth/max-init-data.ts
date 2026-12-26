import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

// https://dev.max.ru/docs/webapps/validation — Bridge уже извлёк WebAppData из фрагмента.
const lifetime = 300;
const clockSkew = 30;
const launch = z.object({
  auth_date: z.string().regex(/^[1-9]\d{0,10}$/).transform(Number),
  query_id: z.string().trim().min(1).max(256),
  user: z.string().min(1),
  hash: z.string().regex(/^[a-f\d]{64}$/i),
});
const user = z.object({ id: z.bigint().positive().max(9223372036854775807n) });

export function verifyMaxInitData(raw: unknown, token: string, now = Date.now()) {
  if (!token || typeof raw !== 'string' || Buffer.byteLength(raw) > 8192) return;
  const fields = new Map<string, string>();
  try {
    for (const pair of raw.split('&')) {
      const at = pair.indexOf('=');
      if (at < 1 || fields.size >= 32) return;
      const key = decodeURIComponent(pair.slice(0, at));
      const value = decodeURIComponent(pair.slice(at + 1).replace(/\+/g, ' '));
      if (!/^[a-z][a-z0-9_]*$/.test(key) || fields.has(key) || /[\r\n\0]/.test(value)) return;
      fields.set(key, value);
    }
    const parsed = launch.safeParse(Object.fromEntries(fields));
    if (!parsed.success) return;
    const { auth_date, hash } = parsed.data;
    const seconds = Math.floor(now / 1000);
    if (auth_date > seconds + clockSkew || seconds >= auth_date + lifetime) return;
    fields.delete('hash');
    const data = [...fields.keys()].sort().map(key => key + '=' + fields.get(key)).join('\n');
    const secret = createHmac('sha256', 'WebAppData').update(token).digest();
    const signature = createHmac('sha256', secret).update(data).digest();
    if (!timingSafeEqual(signature, Buffer.from(hash, 'hex'))) return;

    // Node 24 передаёт исходный числовой литерал. Не преобразуем округлённый Number в ID.
    const identity = user.safeParse(JSON.parse(parsed.data.user, (key, value, context?: { source?: string }) => {
      if (key !== 'id' || typeof value !== 'number') return value;
      const source = context?.source;
      return source && /^[1-9]\d{0,18}$/.test(source) ? BigInt(source) : null;
    }));
    if (!identity.success) return;
    return {
      maxId: identity.data.id.toString(),
      fingerprint: createHash('sha256').update(signature).digest('hex'),
      expires: new Date((auth_date + lifetime) * 1000),
    };
  } catch {
    // Повреждённая кодировка или JSON. Не возвращать ошибку парсера с фрагментом входа.
    return;
  }
}
