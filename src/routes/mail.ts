import { proxyAvailable, sortWithDeepSeek } from '../services/proxyapi.js';
import { callback, mountMiniLogin } from './mini-login.js';
import { createHmac } from 'node:crypto';
import { LinkError } from '../database/links.js';
import { json, Router, type ErrorRequestHandler, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { categories, type MailAccount, type MailDetail } from '../../shared/types/mail.js';
import type { mailStore } from '../database/mail.js';
import type { MailProvider } from '../providers/mail-provider.js';
import { configSchema, googleAccess, localOrigin } from '../auth/oauth.js';
import type { maxSessions } from '../auth/max-sessions.js';
import { Sessions, type Owner } from '../auth/sessions.js';
import { tokenVault } from '../auth/tokens.js';

export type Access = Omit<ReturnType<typeof googleAccess>, 'mailbox'> & { mailbox(refresh: string): MailProvider };
const page = z.strictObject({ pageToken: z.string().min(1).max(2048).optional() });
const params = z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) });
const correction = z.strictObject({ category: z.enum(categories).nullable() });
const empty = z.strictObject({});

export function mailRouter(store: ReturnType<typeof mailStore>, config: z.infer<typeof configSchema>,
  client?: Access, mini?: ReturnType<typeof maxSessions>) {
  const google = client ?? googleAccess(config, mini ? mini.origin + '/auth/google/callback' : undefined);
  const router = Router();
  const links = store.links(config.SESSION_SECRET);
  const sessions = mini ?? new Sessions(config.SESSION_SECRET);
  const vault = tokenVault(config.TOKEN_ENCRYPTION_KEY);

  if (sessions instanceof Sessions) {
    router.use((req, res, next) => {
      res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
        'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' });
      if (req.headers.host !== new URL(localOrigin).host || req.headers.forwarded ||
          Object.keys(req.headers).some(key => key.startsWith('x-forwarded-'))) {
        return res.sendStatus(404);
      }
      next();
    });
    router.get('/mail', (_req, res) => res.render('mail', { mode: 'gmail' }));
    router.get('/auth/google', async (req, res) => {
      const previous = sessions.owner(req);
      const account = previous && await store.account(previous);
      if (account && !account.needsLogin && req.query.reauth !== '1') return res.redirect('/mail');
      const { state, verifier } = sessions.issue(req, res);
      res.redirect(google.url(state, verifier));
    });
    router.get('/auth/google/callback', async (req, res) => {
      const query = callback.safeParse(req.query);
      if (!query.success) return res.redirect('/mail?error=state');
      const { state, code, error } = query.data;
      const verifier = sessions.consume(req, state);
      if (!verifier) return res.redirect('/mail?error=state');
      if (error || !code) return res.redirect('/mail?error=' + (error === 'access_denied' ? 'denied' : 'oauth'));
      try {
        const { subject, email, refresh } = await google.exchange(code, verifier);
        const owner = await store.connect(subject, email, refresh ? vault.encrypt(refresh, subject) : undefined);
        if (!owner) return res.redirect('/mail?error=refresh');
        sessions.login(req, res, owner);
        res.redirect('/mail');
      } catch {
        res.redirect('/mail?error=oauth');
      }
    });
  } else {
    mountMiniLogin(router, sessions, links, google, vault, config.SESSION_SECRET);
  }

  type Context = { aiEnabled: boolean; owner: Owner; email: string; refresh(): string; mailbox(): MailProvider };
  const clients = new WeakMap<Owner, { encrypted: string; client: MailProvider }>();
  const authorized = (handler: (req: Request, res: Response, context: Context) => unknown): RequestHandler =>
    async (req, res) => {
      const owner = await sessions.owner(req);
      const account = owner && await store.account(owner);
      if (!owner || !account) return res.status(401).json({ error: 'Подключите Gmail.' });
      if (req.method === 'GET' && req.get('X-CSRF-Token') !== undefined &&
          req.get('X-CSRF-Token') !== sessions.csrf(req)) {
        return res.status(401).json({ error: 'Сессия изменилась. Откройте почту заново.' });
      }
      const refresh = () => vault.decrypt(account.encryptedRefreshToken, account.subject);
      const mailbox = () => {
        if (account.needsLogin) throw new LinkError('Подключите Gmail снова.', 401);
        const cached = clients.get(owner);
        if (cached?.encrypted === account.encryptedRefreshToken) return cached.client;
        const client = google.mailbox(refresh());
        clients.set(owner, { encrypted: account.encryptedRefreshToken, client });
        return client;
      };
      try {
        return await handler(req, res, { owner, aiEnabled: account.aiEnabled, email: account.email, refresh, mailbox });
      } catch (error) {
        const response = (error as { response?: { status?: number; data?: { error?: string } } })?.response;
        if (response?.status === 401 || response?.data?.error === 'invalid_grant') await store.revoked(account);
        if (error instanceof LinkError && error.status === 401 && sessions instanceof Sessions) sessions.logout(res, owner.accountId);
        throw error;
      }
    };

  const action = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('preview'), code: z.string().trim().regex(/^[a-f0-9]{12}$/i) }),
    z.strictObject({ action: z.literal('confirm'), ticket: z.string().length(43), consent: z.literal(true) }),
    z.strictObject({ action: z.enum(['unlink', 'pause', 'resume']), linkId: z.uuid() }),
  ]);
  router.get('/api/max', authorized(async (req, res, { owner, email, aiEnabled }) => {
    if (!empty.safeParse(req.query).success) return res.sendStatus(400);
    const preferencesKey = createHmac('sha256', config.SESSION_SECRET)
      .update('preferences:' + owner.accountId).digest('base64url');
    const settings = await links.settings(owner);
    const { enabled, linkId, needsLogin } = settings;
    res.json({ email, aiEnabled, aiAvailable: proxyAvailable(), ...(mini ? { enabled, linkId, needsLogin } : settings), csrf: sessions.csrf(req), preferencesKey });
  }));
  const protectedAction: RequestHandler = (req, res, next) => {
    const csrf = sessions.csrf(req);
    if (!csrf) return res.status(401).json({ error: 'Подключите Gmail.' });
    if (req.get('Origin') !== (mini?.origin ?? localOrigin) || req.get('X-CSRF-Token') !== csrf ||
      !empty.safeParse(req.query).success) {
      return res.status(403).json({ error: 'Запрос отклонён. Обновите страницу.' });
    }
    next();
  };
  router.post('/api/ai/consent', protectedAction, json({ limit: '1kb' }), authorized(async (req, res, { owner }) => {
    const input = z.strictObject({ consent: z.boolean() }).safeParse(req.body);
    if (!input.success) return res.sendStatus(400);
    if (input.data.consent && !proxyAvailable()) return res.status(503).json({ error: 'Проверьте настройки ProxyAPI на сервере.' });
    await store.setAI(owner, input.data.consent);
    res.json({ aiEnabled: input.data.consent });
  }));

  const custom = z.strictObject({
    ids: z.array(params.shape.id).min(1).max(20),
    groups: z.array(z.strictObject({
      id: params.shape.id, name: z.string().min(1).max(30), description: z.string().max(180),
      words: z.array(z.string().min(1).max(500)).max(250).refine(words => words.join(',').length <= 500),
    })).min(2).max(20),
  });
  router.post('/api/ai/sort', protectedAction, json({ limit: '48kb' }), authorized(async (req, res, { owner, aiEnabled }) => {
    if (!aiEnabled || !proxyAvailable()) return res.sendStatus(403);
    const input = custom.safeParse(req.body);
    if (!input.success || !input.data.groups.some(group => group.id === 'other')) return res.sendStatus(400);
    // Клиент передаёт только ID. Заголовки берём из почты текущего владельца.
    const items = await store.saved(owner, input.data.ids);
    if (items.length !== input.data.ids.length) return res.sendStatus(404);
    // Согласие могло быть отозвано с другого устройства во время чтения писем.
    if (!(await store.account(owner))?.aiEnabled) return res.sendStatus(403);
    const result = await sortWithDeepSeek(input.data.groups, items);
    if (!result.length) return res.status(503).json({ error: 'DeepSeek недоступен. Используем правила.' });
    res.json({ results: items.map((item, i) => ({ id: item.externalId, category: result[i] })) });
  }));

  router.post('/api/max', protectedAction, json({ limit: '1kb' }), authorized(async (req, res, { owner, mailbox }) => {
    const input = action.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Проверьте параметры запроса и формат кода.' });
    const data = input.data;
    if (mini && data.action !== 'pause' && data.action !== 'resume') return res.sendStatus(403);
    const csrf = sessions.csrf(req);
    if (!csrf) throw new LinkError('Сессия истекла.', 401);
    if (data.action === 'preview') return res.json(await links.preview(owner, csrf, data.code));
    const cursor = async () => {
      const value = await mailbox().currentCursor();
      if (sessions.csrf(req) !== csrf) throw new LinkError();
      return value;
    };
    if (data.action === 'confirm') await links.confirm(owner, csrf, data.ticket, await cursor());
    else await links.update(owner, data.linkId, data.action, data.action === 'resume' ? await cursor() : undefined);
    res.json({ ok: true });
  }));

  if (sessions instanceof Sessions) {
    router.post('/auth/google/disconnect', protectedAction, authorized(async (req, res, { owner, refresh }) => {
      if (req.get('X-Mail-Action') !== 'disconnect') return res.sendStatus(403);
      await store.remove(owner);
      sessions.logout(res, owner.accountId);
      let revoked = false;
      try {
        revoked = await google.revoke(refresh());
      } catch { /* Локальные данные удалены даже при недоступности Google. */ }
      res.json({ revoked });
    }));
  }

  router.get('/api/account', authorized((req, res, { email }) => {
    if (!empty.safeParse(req.query).success) return res.status(400).json({ error: 'Лишние параметры.' });
    res.json({ email } satisfies MailAccount);
  }));
  router.get('/api/messages', authorized(async (req, res, { owner, mailbox }) => {
    const query = page.safeParse(req.query);
    if (!query.success) return res.status(400).json({ error: 'Проверьте параметры страницы.' });
    const token = query.data.pageToken;
    const result = await mailbox().list(token ? { pageToken: token } : {});
    if (mini) await mini.owner(req);
    const messages = await store.save(owner, result.messages);
    res.json({ ...result, messages });
  }));
  // Избранное хранит только идентификаторы. Возвращаем метаданные из уже открытых страниц владельца.
  router.post('/api/messages/saved', protectedAction, json({ limit: '48kb' }), authorized(async (req, res, { owner }) => {
    const input = z.strictObject({ ids: z.array(params.shape.id).min(1).max(300) }).safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Проверьте список писем.' });
    res.json({ messages: await store.saved(owner, input.data.ids) });
  }));
  router.get('/api/messages/:id', authorized(async (req, res, { owner, mailbox }) => {
    const input = params.safeParse(req.params);
    if (!input.success || !empty.safeParse(req.query).success) {
      return res.status(400).json({ error: 'Неверные параметры письма.' });
    }
    const mail = await store.message(owner, input.data.id);
    if (!mail) return res.status(404).json({ error: 'Письмо не найдено.' });
    const text = await mailbox().getPlainText(mail.externalId);
    if (mini) await mini.owner(req);
    res.json({ ...mail, text } satisfies MailDetail);
  }));

  router.post('/api/messages/:id/read', protectedAction, json({ limit: '1kb' }),
    authorized(async (req, res, { owner, mailbox }) => {
      const path = params.safeParse(req.params);
      if (!path.success || !empty.safeParse(req.body).success) return res.sendStatus(400);
      const mail = await store.message(owner, path.data.id);
      if (!mail) return res.status(404).json({ error: 'Письмо не найдено.' });
      if (mini) await mini.owner(req);
      try {
        await mailbox().markRead(mail.externalId);
      } catch (error) {
        const response = (error as { response?: { status?: number; data?: { error?: {
          errors?: { reason?: string }[]; details?: { reason?: string }[];
        } } } })?.response;
        const failure = response?.data?.error;
        if (response?.status === 403 && (failure?.errors?.some(e => e.reason === 'insufficientPermissions') ||
            failure?.details?.some(e => e.reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'))) {
          return res.status(409).json({ error: 'Для отметки прочтения обновите доступ к Gmail.' });
        }
        throw error;
      }
      res.json({ externalId: mail.externalId, unread: false });
    }));

  router.patch('/api/messages/:id/category', protectedAction, json({ limit: '1kb' }),
    authorized(async (req, res, { owner }) => {
      const path = params.safeParse(req.params);
      const input = correction.safeParse(req.body);
      if (!path.success || !input.success) return res.status(400).json({ error: 'Проверьте письмо и категорию.' });
      const result = await store.setCategory(owner, path.data.id, input.data.category);
      if (!result) return res.status(404).json({ error: 'Письмо не найдено.' });
      res.json(result);
    }));

  const errors: ErrorRequestHandler = (error, req, res, _next) => {
    if (error instanceof LinkError) return res.status(error.status).json({ error: error.message });
    if (error?.status === 400 || error?.status === 413 || error?.status === 415) {
      return res.status(400).json({ error: 'Некорректный запрос.' });
    }
    const status = error?.response?.status;
    if (status === 401 || error?.response?.data?.error === 'invalid_grant') {
      if (sessions instanceof Sessions) {
        const owner = sessions.owner(req);
        if (owner) sessions.logout(res, owner.accountId);
      }
      return res.status(401).json({ error: 'Доступ истёк или отозван. Подключите Gmail снова.' });
    }
    if (status === 403) return res.status(403).json({ error: 'Google ограничил доступ к почте.' });
    if (status === 404) return res.status(404).json({ error: 'Письмо больше недоступно.' });
    if (status === 429) return res.status(429).json({ error: 'Лимит Google. Повторите позже.' });
    if (status === 400 || error instanceof URIError) return res.status(400).json({ error: 'Некорректный запрос.' });
    res.status(503).json({ error: 'Почта временно недоступна. Повторите позже.' });
  };
  router.use(errors);
  return router;
}
