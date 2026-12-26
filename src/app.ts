import type { Router } from 'express';
import express from 'express';
import { health } from './routes/health.js';

export function createApp(check?: () => Promise<unknown>, mail?: Router) {
  const app = express();
  app.disable('x-powered-by');
  app.set('view engine', 'ejs');
  app.use('/assets', express.static('public/assets'));
  app.get('/health', health(check));
  app.get('/status', (_req, res) => res.render('status', { title: 'Почта ВятГУ' }));
  app.get('/', (_req, res) => res.redirect('/mail'));
  app.get('/demo', (_req, res) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; base-uri 'none'; object-src 'none'; script-src 'self' https://st.max.ru/js/max-web-app.js",
      'Referrer-Policy': 'no-referrer',
    });
    res.render('index');
  });
  if (mail) app.use(mail);
  else app.get('/mail', (_req, res) => res.render('mail', { mode: 'unconfigured' }));
  return app;
}
