import { and, eq } from 'drizzle-orm';
import type { MailMetadata } from '../../shared/types/mail.js';
import type { Owner } from '../auth/sessions.js';
import type { connectDatabase } from './client.js';
import { users, accounts, messages } from './schema.js';

type Database = ReturnType<typeof connectDatabase>['db'];
const owned = (owner: Owner) => and(eq(accounts.id, owner.accountId),
  eq(accounts.userId, owner.userId), eq(accounts.provider, 'gmail'));

export function mailStore(db: Database) {
  return {
    async connect(subject: string, email: string, encrypted?: string) {
      return db.transaction(async tx => {
        const [existing] = await tx.select().from(accounts).where(and(
          eq(accounts.provider, 'gmail'), eq(accounts.subject, subject),
        )).for('update');
        if (existing) {
          await tx.update(accounts).set({ email, encryptedRefreshToken: encrypted ?? existing.encryptedRefreshToken })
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
      if (!items.length) return;
      await db.insert(messages).values(items.map(item => ({
        accountId, externalId: item.externalId, sender: item.sender, subject: item.subject,
        receivedAt: new Date(item.receivedAt),
      }))).onConflictDoNothing({ target: [messages.accountId, messages.externalId] });
    },
    async message(owner: Owner, id: string) {
      const [row] = await db.select({ externalId: messages.externalId, subject: messages.subject,
        sender: messages.sender, receivedAt: messages.receivedAt }).from(messages)
        .innerJoin(accounts, eq(messages.accountId, accounts.id))
        .where(and(owned(owner), eq(messages.externalId, id)));
      return row && { ...row, receivedAt: row.receivedAt.toISOString() };
    },
    async remove(owner: Owner) {
      await db.delete(accounts).where(owned(owner));
    },
  };
}
