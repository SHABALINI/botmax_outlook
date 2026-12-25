import { deliver, type Send } from './notifications.js';
import { googleAccess, type configSchema } from '../auth/oauth.js';
import { tokenVault } from '../auth/tokens.js';
import type { Database } from '../database/links.js';
import type { MailProvider } from '../providers/mail-provider.js';
import { dueAccounts, syncAccount, type Mailbox } from './sync.js';
import type { z } from 'zod';

export function startWorker(db: Database, config: z.infer<typeof configSchema>, signal: AbortSignal, send: Send) {
  const google = googleAccess(config);
  const vault = tokenVault(config.TOKEN_ENCRYPTION_KEY);
  const clients = new Map<string, { encrypted: string; provider: MailProvider }>();
  const mailbox: Mailbox = ({ id, encryptedRefreshToken: encrypted, subject }) => {
    const cached = clients.get(id);
    if (cached?.encrypted === encrypted) return cached.provider;
    const provider = google.mailbox(vault.decrypt(encrypted, subject));
    clients.set(id, { encrypted, provider });
    return provider;
  };

  const running = new Map<string, Promise<void>>();
  async function tick() {
    const accounts = await dueAccounts(db);
    const activeIds = new Set(accounts.map(a => a.id));
    for (const id of clients.keys()) if (!activeIds.has(id)) clients.delete(id);
    for (const { id } of accounts) {
      if (signal.aborted || running.has(id)) continue;
      const task = syncAccount(db, id, mailbox, signal)
        .catch(() => console.warn('Gmail: цикл синхронизации прерван'))
        .finally(() => running.delete(id));
      running.set(id, task);
    }
  }

  let current: Promise<void> | undefined;
  const poll = () => {
    if (!current && !signal.aborted) current = tick()
      .catch(() => console.warn('Gmail: нет связи с БД'))
      .finally(() => { current = undefined; });
  };
  const timer = setInterval(poll, 20_000);
  poll();
  const delivery = deliver(db, send, signal);
  return async () => {
    clearInterval(timer);
    await current;
    await Promise.all([delivery, ...running.values()]);
    clients.clear();
  };
}
