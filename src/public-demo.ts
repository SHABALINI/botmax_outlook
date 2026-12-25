import express from 'express';
import { demoMail } from './demo.js';

export function createDemoApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('view engine', 'ejs');
  app.use((_req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow',
    });
    next();
  });
  app.get('/', (_req, res) => res.render('demo', { mail: demoMail }));
  app.get('/demo.css', (_req, res) => res.sendFile('demo.css', { root: 'frontend' }));
  app.use((_req, res) => res.sendStatus(404));
  app.use((_: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.sendStatus(500);
  });
  return app;
}

if (import.meta.main) {
  createDemoApp().listen(3001, '127.0.0.1', () => console.log('Демо на http://127.0.0.1:3001'));
}
