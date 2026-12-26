import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import express from 'express';
import type { z } from 'zod';
import type { miniConfig } from './auth/mini-config.js';
import type { configSchema } from './auth/oauth.js';
import { maxSessions } from './auth/max-sessions.js';
import type { Database } from './database/links.js';
import { mailStore } from './database/mail.js';
import { maxAuthStore } from './database/max-auth.js';
import { mailRouter } from './routes/mail.js';

const assets = new Set(['mail.js', 'mail.css', 'mark.svg', 'manrope-cyrillic-wght-normal.woff2',
  'manrope-latin-wght-normal.woff2']);
const routes = {
  GET: /^\/api\/(?:auth\/status|account|max|messages(?:\/[a-zA-Z0-9_-]{1,128})?)$/,
  POST: /^\/api\/(?:auth\/(?:max|logout|gmail)|max|messages\/saved)$/,
  PATCH: /^\/api\/messages\/[a-zA-Z0-9_-]{1,128}\/category$/,
};

export function createMiniApp(db: Database, config: z.infer<typeof configSchema>, mini: z.infer<typeof miniConfig>,
  google?: Parameters<typeof mailRouter>[2]) {
  const app = express();
  const secret = Buffer.from(mini.MAX_MINI_PROXY_SECRET);
  const host = new URL(mini.MAX_MINI_ORIGIN).host;
  app.set('view engine', 'ejs');
  app.disable('x-powered-by');
  app.disable('etag');
  app.set('trust proxy', (ip: string, hop: number) => hop === 0 && ip === '127.0.0.1');
  app.use((req, res, next) => {
    res.set({
      'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Robots-Tag': 'noindex, nofollow',
    });
    // Единственный доверенный TLS-прокси заменяет все заголовки, включая IP клиента.
    const proof = Buffer.from(req.get('X-Mini-Proxy') ?? '');
    const forwarded = Object.keys(req.headers).some(name => name === 'forwarded' ||
      (name.startsWith('x-forwarded-') && name !== 'x-forwarded-for' && name !== 'x-forwarded-proto'));
    if (req.socket.remoteAddress !== '127.0.0.1' || proof.length !== secret.length ||
        !timingSafeEqual(proof, secret) || forwarded || req.get('X-Forwarded-Proto') !== 'https' ||
        !isIP(req.get('X-Forwarded-For') ?? '') || req.headersDistinct.host?.length !== 1) {
      return res.sendStatus(404);
    }
    if (req.headers.host !== host || !req.url.startsWith('/')) return res.sendStatus(404);
    if (req.method === 'GET' && req.path === '/') {
      res.set('Content-Security-Policy', "default-src 'self'; script-src 'self' https://st.max.ru/js/max-web-app.js; " +
        "base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'");
      return res.render('mail', { mode: 'max' });
    }
    if (req.method === 'GET' && req.path.startsWith('/assets/') && assets.has(req.path.slice(8))) {
      return res.sendFile(req.path.slice(8), { root: 'public/assets', cacheControl: false },
        error => { if (error && !res.headersSent) res.sendStatus(404); });
    }
    if (req.method === 'GET' && (req.path === '/connect/google' ||
        (req.path === '/auth/google/callback' && req.url.includes('?')))) return next();
    const method = req.method;
    if ((method !== 'GET' && method !== 'POST' && method !== 'PATCH') || !routes[method].test(req.path) ||
        !req.url.startsWith('/api/')) return res.sendStatus(404);
    if (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin') return res.sendStatus(403);
    next();
  });
  const sessions = maxSessions(maxAuthStore(db), mini.MAX_BOT_TOKEN, mini.MAX_MINI_ORIGIN);
  app.use(mailRouter(mailStore(db), config, google, sessions));
  app.use((_req, res) => res.sendStatus(404));
  const errors: express.ErrorRequestHandler = (_error, _req, res, _next) => {
    if (!res.headersSent) res.sendStatus(503);
  };
  app.use(errors);
  return app;
}
