import { Router, type ErrorRequestHandler, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import type { MailAccount, MailDetail } from '../../shared/types/mail.js';
import type { mailStore } from '../database/mail.js';
import type { MailProvider } from '../providers/mail-provider.js';
import { configSchema, googleAccess, localOrigin } from '../auth/oauth.js';
import { Sessions, type Owner } from '../auth/sessions.js';
import { tokenVault } from '../auth/tokens.js';

type Access = Omit<ReturnType<typeof googleAccess>, 'mailbox'> & { mailbox(refresh: string): MailProvider };
const callback = z.object({ state: z.string().length(43), code: z.string().min(1).max(4096).optional(),
  error: z.string().optional() });
const page = z.strictObject({ pageToken: z.string().min(1).max(2048).optional() });
const params = z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) });
const empty = z.strictObject({});

export function mailRouter(store: ReturnType<typeof mailStore>, config: z.infer<typeof configSchema>,
  google: Access = googleAccess(config)) {
  const router = Router();
  const sessions = new Sessions(config.SESSION_SECRET);
  const vault = tokenVault(config.TOKEN_ENCRYPTION_KEY);

  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
      'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' });
    if (req.headers.host !== new URL(localOrigin).host || req.headers.forwarded || req.headers['x-forwarded-for']) {
      return res.sendStatus(404);
    }
    next();
  });
  router.get('/mail', (_req, res) => res.render('mail'));
  router.get('/auth/google', (req, res) => {
    if (sessions.owner(req)) return res.redirect('/mail');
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

  type Context = { owner: Owner; email: string; refresh(): string; mailbox(): MailProvider };
  const clients = new WeakMap<Owner, MailProvider>();
  const authorized = (handler: (req: Request, res: Response, context: Context) => unknown): RequestHandler =>
    async (req, res) => {
      const owner = sessions.owner(req);
      const account = owner && await store.account(owner);
      if (!owner || !account) return res.status(401).json({ error: 'Подключите Gmail.' });
      const refresh = () => vault.decrypt(account.encryptedRefreshToken, account.subject);
      const mailbox = () => {
        const client = clients.get(owner) ?? google.mailbox(refresh());
        clients.set(owner, client);
        return client;
      };
      return handler(req, res, { owner, email: account.email, refresh, mailbox });
    };

  router.post('/auth/google/disconnect', authorized(async (req, res, { owner, refresh }) => {
    if (req.get('Origin') !== localOrigin || req.get('X-Mail-Action') !== 'disconnect') {
      return res.status(403).json({ error: 'Запрос отклонён. Обновите страницу.' });
    }
    await store.remove(owner);
    sessions.logout(res, owner.accountId);
    let revoked = false;
    try {
      revoked = await google.revoke(refresh());
    } catch { /* Локальные данные удалены даже при недоступности Google. */ }
    res.json({ revoked });
  }));

  router.get('/api/account', authorized((req, res, { email }) => {
    if (!empty.safeParse(req.query).success) return res.status(400).json({ error: 'Лишние параметры.' });
    res.json({ email } satisfies MailAccount);
  }));
  router.get('/api/messages', authorized(async (req, res, { owner, mailbox }) => {
    const query = page.safeParse(req.query);
    if (!query.success) return res.status(400).json({ error: 'Проверьте параметры страницы.' });
    const token = query.data.pageToken;
    const result = await mailbox().list(token ? { pageToken: token } : {});
    await store.save(owner.accountId, result.messages);
    res.json(result);
  }));
  router.get('/api/messages/:id', authorized(async (req, res, { owner, mailbox }) => {
    const input = params.safeParse(req.params);
    if (!input.success || !empty.safeParse(req.query).success) {
      return res.status(400).json({ error: 'Неверные параметры письма.' });
    }
    const mail = await store.message(owner, input.data.id);
    if (!mail) return res.status(404).json({ error: 'Письмо не найдено.' });
    const text = await mailbox().getPlainText(mail.externalId);
    res.json({ ...mail, text } satisfies MailDetail);
  }));

  const errors: ErrorRequestHandler = (error, req, res, _next) => {
    const status = error?.response?.status;
    if (status === 401 || error?.response?.data?.error === 'invalid_grant') {
      const owner = sessions.owner(req);
      if (owner) sessions.logout(res, owner.accountId);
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
