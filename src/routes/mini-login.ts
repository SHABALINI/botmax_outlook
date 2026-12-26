import { randomBytes, randomInt } from 'node:crypto';
import { json, type Router } from 'express';
import { z } from 'zod';
import { Sessions } from '../auth/sessions.js';
import type { tokenVault } from '../auth/tokens.js';
import type { maxSessions } from '../auth/max-sessions.js';
import { LinkError, type linkStore } from '../database/links.js';
import type { Access } from './mail.js';

export const callback = z.object({ state: z.string().length(43), code: z.string().min(1).max(4096).optional(),
  error: z.string().optional() });

export function mountMiniLogin(router: Router, sessions: ReturnType<typeof maxSessions>,
  links: ReturnType<typeof linkStore>, google: Access, vault: ReturnType<typeof tokenVault>, secret: string) {
  // Внешний браузер не получает сессию чтения почты. Только MAX может завершить привязку.
  const browser = new Sessions(secret, '__Host-google_flow');
  type Flow = { upgradeBinding?: string; maxId: string; ticket: string; expires: number };
  type Pending = Flow & { code: string; attempts: number; subject: string; encrypted: string; email: string };
  const current = new Map<string, Flow>();
  const starts = new Map<string, Flow>();
  const callbacks = new Map<string, Flow>();
  const pending = new Map<string, Pending>();
  setInterval(() => {
    for (const map of [current, starts, callbacks, pending]) {
      for (const [key, value] of map) if (value.expires <= Date.now()) map.delete(key);
    }
  }, 60000).unref();

  router.get('/connect/google', (req, res) => {
    const ticket = req.query.ticket;
    const flow = typeof ticket === 'string' && starts.get(ticket);
    if (!flow || current.get(flow.maxId)?.ticket !== flow.ticket || flow.expires <= Date.now()) return res.status(400).send('Начните вход заново в MAX.');
    starts.delete(flow.ticket);
    const { state, verifier } = browser.issue(req, res);
    callbacks.set(state, flow);
    res.redirect(google.url(state, verifier));
  });
  router.get('/auth/google/callback', async (req, res) => {
    const fail = () => res.status(400).send('Вход не завершён. Вернитесь в MAX и повторите подключение Gmail.');
    const input = callback.safeParse(req.query);
    if (!input.success) return fail();
    const { state, code, error } = input.data;
    const flow = callbacks.get(state);
    const verifier = browser.consume(req, state);
    if (!verifier || !flow || flow.expires <= Date.now()) return fail();
    callbacks.delete(state);
    if (!code || error) return fail();
    try {
      const { subject, email, refresh } = await google.exchange(code, verifier);
      if (!refresh || current.get(flow.maxId) !== flow || flow.expires <= Date.now()) return fail();
      const pin = String(randomInt(10000000, 100000000));
      pending.set(flow.maxId, { ...flow, subject, email, encrypted: vault.encrypt(refresh, subject),
        code: pin, attempts: 0 });
      res.set('Content-Security-Policy', "default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'");
      return res.render('google-code', { pin, email, minutes: Math.ceil((flow.expires - Date.now()) / 60000) });
    } catch { return fail(); }
  });
  router.use(sessions.router);
  const connect = z.discriminatedUnion('action', [
    z.strictObject({ action: z.enum(['prepare', 'start', 'upgrade']) }),
    z.strictObject({ action: z.literal('confirm'), code: z.string().regex(/^\d{8}$/), consent: z.literal(true) }),
  ]);
  router.post('/api/auth/gmail', sessions.limit, json({ limit: '1kb' }), async (req, res) => {
    const { session, binding } = await sessions.current(req);
    if (req.get('X-CSRF-Token') !== session.csrf) return res.sendStatus(403);
    const input = connect.safeParse(req.body);
    if (!input.success) return res.sendStatus(400);
    const { maxId } = session;
    const active = binding && !binding.needsLogin ? binding.bindingId : undefined;
    if (input.data.action !== 'confirm') {
      if ((input.data.action === 'upgrade') !== !!active) throw new LinkError('Проверьте подключение Gmail.');
      if (input.data.action === 'prepare' && (pending.get(maxId)?.expires ?? 0) > Date.now()) {
        return res.json({ pending: true });
      }
      if (starts.size + callbacks.size + pending.size >= 10000) return res.sendStatus(429);
      const ticket = randomBytes(32).toString('base64url');
      const expires = Date.now() + 600000;
      await links.beginMini(maxId, ticket);
      pending.delete(maxId);
      const flow = { ticket, maxId, expires, ...(active && { upgradeBinding: active }) };
      current.set(maxId, flow);
      starts.set(ticket, flow);
      return res.json({ path: '/connect/google?ticket=' + ticket });
    }
    const flow = pending.get(maxId);
    if (!flow || flow.upgradeBinding !== active || current.get(flow.maxId)?.ticket !== flow.ticket || flow.expires <= Date.now() || flow.code !== input.data.code) {
      if (flow && ++flow.attempts >= 5) pending.delete(maxId);
      throw new LinkError('Код неверен или устарел. Проверьте код или начните вход заново.');
    }
    pending.delete(maxId);
    const { ticket, subject, encrypted, email } = flow;
    const cursor = active ? undefined : await google.mailbox(vault.decrypt(encrypted, subject)).currentCursor();
    if ((await sessions.current(req)).session !== session) throw new LinkError();
    session.owner = await links.finishMini(maxId, ticket, subject, email, encrypted, cursor, active);
    res.json({ ok: true });
  });
}
