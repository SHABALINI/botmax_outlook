import { and, eq, getTableColumns, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import type { MailProvider } from '../providers/mail-provider.js';
import type { MailMetadata } from '../../shared/types/mail.js';
import { pauseRevoked, type Database, type Transaction } from '../database/links.js';
import { accounts, messages, users } from '../database/schema.js';

export type Mailbox = (account: typeof accounts.$inferSelect) => MailProvider;
export const active = and(eq(accounts.provider, 'gmail'), isNotNull(accounts.linkId),
  isNotNull(accounts.syncCursor), isNotNull(accounts.initializedAt), isNotNull(users.maxId),
  eq(users.notificationsEnabled, true), eq(accounts.needsLogin, false));

export function dueAccounts(db: Database) {
  return db.select({ id: accounts.id }).from(accounts).innerJoin(users, eq(users.id, accounts.userId))
    .where(and(active, or(isNull(accounts.syncAfter), lte(accounts.syncAfter, new Date()))));
}

async function enqueue(tx: Transaction, accountId: string, items: MailMetadata[]) {
  // Строка из /mail уже может существовать. Повтор не меняет отметку доставки или срок повтора.
  for (let i = 0; i < items.length; i += 250) {
    await tx.insert(messages).values(items.slice(i, i + 250).map(item => ({
      accountId, externalId: item.externalId, sender: item.sender, subject: item.subject,
      receivedAt: new Date(item.receivedAt), notifyPending: true,
    }))).onConflictDoUpdate({
      target: [messages.accountId, messages.externalId],
      set: { notifyPending: true },
      setWhere: and(isNull(messages.notifiedAt), eq(messages.deliveryAttempts, 0), eq(messages.notifyPending, false))!,
    });
  }
}

export function syncAccount(db: Database, id: string, mailbox: Mailbox, signal: AbortSignal) {
  return db.transaction(async tx => {
    const lock = await tx.execute(sql`select pg_try_advisory_xact_lock(41202, hashtext(${id})) as acquired`);
    if (!lock.rows[0]?.acquired) return;
    const [account] = await tx.select(getTableColumns(accounts)).from(accounts)
      .innerJoin(users, eq(users.id, accounts.userId)).where(and(active, eq(accounts.id, id),
        or(isNull(accounts.syncAfter), lte(accounts.syncAfter, new Date()))));
    if (!account?.syncCursor || !account.linkId || !account.initializedAt || signal.aborted) return;

    // Во время чтения Gmail пользователь может выйти или сменить привязку.
    const current = and(eq(accounts.id, id), eq(accounts.linkId, account.linkId),
      eq(accounts.syncCursor, account.syncCursor), eq(accounts.encryptedRefreshToken, account.encryptedRefreshToken));
    let result: Awaited<ReturnType<MailProvider['changes']>>;
    try {
      result = await mailbox(account).changes(account.syncCursor, signal);
    } catch (error) {
      if (signal.aborted) return;
      const response = (error as { response?: { status?: number; data?: { error?: string } } })?.response;
      const revoked = response?.status === 401 || response?.data?.error === 'invalid_grant';
      if (revoked) return pauseRevoked(tx, account);
      const failures = Math.min(account.syncFailures + 1, 10);
      const delay = Math.min(3600, (response?.status === 429 || response?.status === 403 ? 120 : 30) * 2 ** (failures - 1));
      await tx.update(accounts).set({ syncAfter: new Date(Date.now() + delay * 1000), syncFailures: failures })
        .where(current);
      return;
    }
    if (signal.aborted) return;
    const [valid] = await tx.select({ id: accounts.id }).from(accounts).where(current).for('update');
    if (!valid) return;
    const since = account.initializedAt.getTime();
    const recent = result.messages.filter(m => Date.parse(m.receivedAt) >= since);
    await enqueue(tx, id, recent);
    await tx.update(accounts).set({ syncCursor: result.cursor, syncFailures: 0, syncAfter: null,
      ...result.reset && { initializedAt: new Date() } }).where(current);
  });
}
