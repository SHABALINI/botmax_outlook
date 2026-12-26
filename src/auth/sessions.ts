import { createHmac, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';

export type Owner = { userId: string; accountId: string; bindingId?: string };
const random = () => randomBytes(32).toString('base64url');
const cookie = 'mail_session';
const minute = 60_000;
type Session = {
  expires: number;
  owner?: Owner;
  csrf?: string;
  pending?: { state: string; verifier: string };
};

export class Sessions {
  private store = new Map<string, Session>();
  private sweep() {
    for (const [key, entry] of this.store) {
      if (entry.expires <= Date.now()) this.store.delete(key);
    }
  }
  constructor(private secret: string) {
    setInterval(() => this.sweep(), minute).unref();
  }

  private key(id: string) {
    return createHmac('sha256', this.secret).update(id).digest('hex');
  }

  private read(req: Request) {
    const id = req.headers.cookie?.match(/(?:^|;\s*)mail_session=([\w-]{43})(?:;|$)/)?.[1];
    if (!id) return;
    const key = this.key(id);
    const session = this.store.get(key);
    if (session && session.expires > Date.now()) return { key, session };
  }

  private rotate(req: Request, res: Response, session: Session) {
    const prior = this.read(req);
    if (prior) this.store.delete(prior.key);
    const id = random();
    this.store.set(this.key(id), session);
    res.cookie(cookie, id, { httpOnly: true, sameSite: 'lax', secure: req.secure,
      maxAge: session.expires - Date.now(), path: '/' });
  }

  issue(req: Request, res: Response) {
    const pending = { state: random(), verifier: random() };
    this.rotate(req, res, { pending, expires: Date.now() + 10 * minute });
    return pending;
  }

  consume(req: Request, state: string) {
    const entry = this.read(req);
    if (!entry || entry.session.pending?.state !== state) return;
    this.store.delete(entry.key);
    return entry.session.pending.verifier;
  }

  login(req: Request, res: Response, owner: Owner) {
    this.rotate(req, res, { owner, csrf: random(), expires: Date.now() + 60 * minute });
  }

  csrf(req: Request) {
    return this.read(req)?.session.csrf;
  }

  owner(req: Request) {
    return this.read(req)?.session.owner;
  }

  logout(res: Response, accountId: string) {
    for (const [key, entry] of this.store) {
      if (entry.owner?.accountId === accountId) this.store.delete(key);
    }
    res.clearCookie(cookie, { path: '/', httpOnly: true, sameSite: 'lax', secure: res.req.secure });
  }
}
