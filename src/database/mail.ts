import { categoryColumns, saveMessages } from './message-categories.js';
import { and, eq, inArray } from 'drizzle-orm';
import { categoryFields } from '../services/classification.js';
import type { Category, MailMetadata } from '../../shared/types/mail.js';
import type { Owner } from '../auth/sessions.js';
import { type Database, LinkError, owned, disconnect, linkStore, pauseRevoked } from './links.js';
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
          // После отзыва и повторного OAuth прежняя сессия MAX не получает доступ обратно.
          await tx.update(accounts).set({ email, needsLogin: false,
            ...(existing.needsLogin && { bindingId: crypto.randomUUID() }),
            encryptedRefreshToken: encrypted ?? existing.encryptedRefreshToken })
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
    async setAI(owner: Owner, aiEnabled: boolean) {
      const [updated] = await db.update(accounts).set({ aiEnabled }).where(owned(owner)).returning({ id: accounts.id });
      if (!updated) throw new LinkError('Связь с почтой изменилась.', 401);
    },
    async save(target: string | Owner, items: MailMetadata[]) {
      const accountId = typeof target === 'string' ? target : target.accountId;
      if (!items.length) return [];
      return db.transaction(async tx => {
        // Как в History, берём блокировку аккаунта до строк писем (включая проверку FK).
        const [account] = await tx.select({ id: accounts.id, aiEnabled: accounts.aiEnabled }).from(accounts)
          .where(typeof target === 'string' ? eq(accounts.id, accountId) : owned(target)).for('share');
        if (!account && typeof target !== 'string') throw new LinkError('Связь с почтой изменилась.', 401);
        if (!account) throw new Error('Аккаунт отключён');
        return saveMessages(tx, accountId, items, 'list', account.aiEnabled);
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
      return db.transaction(async tx => {
        if (owner.bindingId) {
          // Не позволяем отвязке завершиться между проверкой связи и записью.
          const [current] = await tx.select({ id: accounts.id }).from(accounts).where(owned(owner)).for('share');
          if (!current) throw new LinkError('Связь с почтой изменилась.', 401);
        }
        const [row] = await tx.update(messages).set({ categoryOverride }).from(accounts)
          .where(and(owned(owner), eq(messages.accountId, accounts.id), eq(messages.externalId, externalId)))
          .returning({ externalId: messages.externalId, ...categoryColumns });
        if (row) return { externalId: row.externalId, ...categoryFields(row) };
      });
    },
    async remove(owner: Owner) {
      await disconnect(db, owner);
    },
  };
}
