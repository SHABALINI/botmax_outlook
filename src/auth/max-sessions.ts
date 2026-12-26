import { createHash, randomBytes } from 'node:crypto';
import { json, Router, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import type { maxAuthStore } from '../database/max-auth.js';
import { LinkError } from '../database/links.js';
import { verifyMaxInitData } from './max-init-data.js';

type Store = ReturnType<typeof maxAuthStore>;
type Binding = Awaited<ReturnType<Store['binding']>>;
type Session = {
  maxId: string;
  fingerprint: string;
  owner: Binding;
  csrf: string;
  expires: number;
};
const cookie = '__Host-max_session';
const options = { path: '/', httpOnly: true, secure: true, sameSite: 'none', partitioned: true } as const;
const random = () => randomBytes(32).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const input = z.strictObject({ initData: z.string().min(1).max(8192) });
const lifetime = 30 * 60_000;
const expired = () => new LinkError('Откройте приложение заново в MAX.', 401);

export function maxSessions(store: Store, token: string, origin: string) {
  const router = Router();
  const sessions = new Map<string, Session>();
  const attempts = new Map<string, { count: number; until: number }>();
  setInterval(() => {
    const now = Date.now();
    for (const [key, s] of sessions) if (s.expires <= now) sessions.delete(key);
    for (const [key, a] of attempts) if (a.until <= now) attempts.delete(key);
  }, 60_000).unref();

  function read(req: Request) {
    const matches = req.headers.cookie?.split(/;\s*/).filter(s => s.startsWith(cookie + '='));
    const value = matches?.[0]?.slice(cookie.length + 1);
    if (matches?.length !== 1 || !value || !/^[\w-]{43}$/.test(value)) return;
    const key = digest(value);
    const session = sessions.get(key);
    if (session && session.expires > Date.now()) return { key, session };
  }

  async function current(req: Request) {
    const entry = read(req);
    if (!entry) throw expired();
    const { session, key } = entry;
    // При смене общей cookie соседняя вкладка не должна получить почту нового пользователя.
    const expected = req.get('X-CSRF-Token');
    if (req.method === 'GET' && expected !== undefined && expected !== session.csrf) throw expired();
    const owner = session.owner;
    const binding = await store.binding(session.maxId);
    if (read(req)?.session !== session || binding?.bindingId !== owner?.bindingId ||
        binding?.accountId !== owner?.accountId || binding?.userId !== owner?.userId) {
      sessions.delete(key);
      throw expired();
    }
    return { session, binding };
  }

  function status(res: Response, session: Session, binding: Binding) {
    res.json({ authenticated: true, gmailConnected: !!binding, needsLogin: binding?.needsLogin ?? false,
      notificationsEnabled: binding?.notificationsEnabled ?? false, csrf: session.csrf });
  }

  const limit: RequestHandler = (req, res, next) => {
    const address = req.ip ?? 'unknown';
    const now = Date.now();
    let window = attempts.get(address);
    if (!window || window.until <= now) {
      if (!window && attempts.size >= 10000) return res.sendStatus(429);
      window = { count: 0, until: now + 60_000 };
      attempts.set(address, window);
    }
    if (++window.count > 20) return res.set('Retry-After', '60').status(429).json({ error: 'Повторите позже.' });
    next();
  };
  router.use((req, res, next) => {
    if (req.headers.host !== new URL(origin).host) return res.sendStatus(404);
    if ((req.method !== 'GET' || req.headers.origin !== undefined) && req.headers.origin !== origin) {
      return res.sendStatus(403);
    }
    if (req.path.startsWith('/api/auth/') && req.url.includes('?')) return res.sendStatus(400);
    next();
  });
  router.post('/api/auth/max', limit, json({ limit: '12kb', inflate: false }), async (req, res) => {
    const body = input.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: 'Проверьте формат запроса.' });
    const verified = verifyMaxInitData(body.data.initData, token);
    if (!verified) throw expired();
    const { maxId, fingerprint, expires } = verified;
    const previous = read(req);
    // Перезагрузка того же WebView с действующей cookie не продлевает срок.
    if (previous?.session.fingerprint === fingerprint) {
      const { session, binding } = await current(req);
      return status(res, session, binding);
    }
    const owner = await store.binding(maxId);
    if (!await store.claim(fingerprint, expires) || expires.getTime() <= Date.now()) throw expired();
    if (previous) sessions.delete(previous.key);
    const id = random();
    const session = { maxId, fingerprint, owner, csrf: random(), expires: Date.now() + lifetime };
    sessions.set(digest(id), session);
    res.cookie(cookie, id, { ...options, maxAge: lifetime });
    status(res, session, owner);
  });
  router.get('/api/auth/status', async (req, res) => {
    const { session, binding } = await current(req);
    status(res, session, binding);
  });
  router.post('/api/auth/logout', (req, res) => {
    const entry = read(req);
    if (!entry) throw expired();
    if (req.get('X-CSRF-Token') !== entry.session.csrf) return res.sendStatus(403);
    sessions.delete(entry.key);
    res.clearCookie(cookie, options);
    res.json({ authenticated: false });
  });
  return {
    router, origin, limit, current,
    csrf: (req: Request) => read(req)?.session.csrf,
    async owner(req: Request) {
      const { session, binding } = await current(req);
      if (!session.owner || !binding) throw new LinkError('Привяжите Gmail через /connect.', 409);
      if (binding.needsLogin) throw new LinkError('Войдите в Google снова во внешнем браузере.', 401);
      return session.owner;
    },
  };
}
