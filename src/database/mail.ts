import { categoryColumns, saveMessages } from './message-categories.js';
import { and, eq, inArray } from 'drizzle-orm';
import { categoryFields } from '../services/classification.js';
import type { Category, MailMetadata } from '../../shared/types/mail.js';
import type { Owner } from '../auth/sessions.js';
import { type Database, owned, disconnect, linkStore, pauseRevoked } from './links.js';
import { users, accounts, messages } from './schema.js';

export function mailStore(db: Database) {
  return {
    links: (secret: string) => linkStore(db, secret),
    revoked: (account: typeof accounts.$inferSelect) => db.transaction(tx => pauseRevoked(tx, account)),
    async connect(subject: string, email: string, encrypted?: string) {
      return db.transaction(async tx => {
        const [existing] = await tx.select().from(accounts).where(and(
          eq(accounts.provider, 'gmail'), eq(accounts.subject, subject),
        )).for('update');
        if (existing) {
          await tx.update(accounts).set({ email, needsLogin: false, encryptedRefreshToken: encrypted ?? existing.encryptedRefreshToken })
            .where(eq(accounts.id, existing.id));
          return { userId: existing.userId, accountId: existing.id };
        }
        if (!encrypted) return;
        const userId = crypto.randomUUID();
        const accountId = crypto.randomUUID();
        await tx.insert(users).values({ id: userId });
        await tx.insert(accounts).values({ id: accountId, userId, subject, email, provider: 'gmail',
          encryptedRefreshToken: encrypted });
        return { userId, accountId };
      });
    },
    async account(owner: Owner) {
      const [row] = await db.select().from(accounts).where(owned(owner));
      return row;
    },
    async save(accountId: string, items: MailMetadata[]) {
      if (!items.length) return [];
      return db.transaction(async tx => {
        // Как в History, берём блокировку аккаунта до строк писем (включая проверку FK).
        const [account] = await tx.select({ id: accounts.id }).from(accounts)
          .where(eq(accounts.id, accountId)).for('key share');
        if (!account) throw new Error('Аккаунт отключён');
        return saveMessages(tx, accountId, items, 'list');
      });
    },
    async saved(owner: Owner, ids: string[]) {
      const rows = await db.select({ externalId: messages.externalId, subject: messages.subject,
        sender: messages.sender, receivedAt: messages.receivedAt, ...categoryColumns }).from(messages)
        .innerJoin(accounts, eq(messages.accountId, accounts.id))
        .where(and(owned(owner), inArray(messages.externalId, ids)));
      return rows.map(({ category, categoryOverride, ...row }) => ({
        ...row, receivedAt: row.receivedAt.toISOString(), ...categoryFields({ category, categoryOverride }),
      }));
    },
    async message(owner: Owner, id: string) {
      return (await this.saved(owner, [id]))[0];
    },
    async setCategory(owner: Owner, externalId: string, categoryOverride: Category | null) {
      const [row] = await db.update(messages).set({ categoryOverride }).from(accounts)
        .where(and(owned(owner), eq(messages.accountId, accounts.id), eq(messages.externalId, externalId)))
        .returning({ externalId: messages.externalId, ...categoryColumns });
      if (row) return { externalId: row.externalId, ...categoryFields(row) };
    },
    async remove(owner: Owner) {
      await disconnect(db, owner);
    },
  };
}
