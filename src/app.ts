import type { Router } from 'express';
import express from 'express';
import { health } from './routes/health.js';

export function createApp(check?: () => Promise<unknown>, mail?: Router) {
  const app = express();
  app.disable('x-powered-by');
  app.set('view engine', 'ejs');
  app.use('/assets', express.static('public/assets'));
  app.get('/health', health(check));
  app.get('/', (_req, res) => res.render('index', { title: 'Почта ВятГУ' }));
  if (mail) app.use(mail);
  return app;
}
