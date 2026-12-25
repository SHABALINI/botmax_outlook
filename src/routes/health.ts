import type { RequestHandler } from 'express';

export function health(check?: () => Promise<unknown>): RequestHandler {
  return async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      await check?.();
      res.json({ status: 'ok', database: check ? 'connected' : 'unconfigured' });
    } catch {
      res.status(503).json({ status: 'error', database: 'unavailable' });
    }
  };
}
