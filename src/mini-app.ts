import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import express, { type Request, type Response } from 'express';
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
  POST: /^\/api\/(?:auth\/(?:max|logout|gmail)|max|ai\/(?:consent|sort)|messages\/(?:saved|[a-zA-Z0-9_-]{1,128}\/read))$/,
  PATCH: /^\/api\/messages\/[a-zA-Z0-9_-]{1,128}\/category$/,
};

const compressBr = promisify(brotliCompress);
const compressGzip = promisify(gzip);

// Только общая оболочка и ресурсы. Не сжимаем сессии, письма или коды OAuth.
async function sendPublic(req: Request, res: Response, body: string) {
  res.vary('Accept-Encoding');
  const encoding = req.acceptsEncodings('br', 'gzip', 'identity');
  if (encoding === 'br' || encoding === 'gzip') {
    const bytes = encoding === 'br'
      ? await compressBr(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } })
      : await compressGzip(body);
    return res.set('Content-Encoding', encoding).send(bytes);
  }
  return res.send(body);
}

export function createMiniApp(db: Database, config: z.infer<typeof configSchema>, mini: z.infer<typeof miniConfig>,
  google?: Parameters<typeof mailRouter>[2]) {
  const app = express();
  const secret = Buffer.from(mini.MAX_MINI_PROXY_SECRET);
  const host = new URL(mini.MAX_MINI_ORIGIN).host;
  app.set('view engine', 'ejs');
  app.disable('x-powered-by');
  app.disable('etag');
  app.set('trust proxy', (ip: string, hop: number) => hop === 0 && ip === '127.0.0.1');
  app.use(async (req, res, next) => {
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
        "base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors https://web.max.ru");
      const html = await new Promise<string>((resolve, reject) => {
        res.render('mail', { mode: 'max' }, (error, body) => error ? reject(error) : resolve(body));
      });
      return sendPublic(req, res.type('html'), html);
    }
    if (req.method === 'GET' && req.path.startsWith('/assets/') && assets.has(req.path.slice(8))) {
      if (req.path === '/assets/mail.js' || req.path === '/assets/mail.css') {
        const body = await readFile('public' + req.path, 'utf8');
        return sendPublic(req, res.type(req.path.endsWith('.js') ? 'js' : 'css'), body);
      }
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
