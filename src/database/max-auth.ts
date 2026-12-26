import { and, eq, isNotNull, lte } from 'drizzle-orm';
import type { Database } from './links.js';
import { accounts, maxLaunches, users } from './schema.js';

export function maxAuthStore(db: Database) {
  return {
    async claim(fingerprint: string, expires: Date) {
      return db.transaction(async tx => {
        await tx.delete(maxLaunches).where(lte(maxLaunches.expiresAt, new Date(Date.now() - 60_000)));
        const rows = await tx.insert(maxLaunches).values({ fingerprint, expiresAt: expires })
          .onConflictDoNothing().returning();
        return rows.length === 1;
      });
    },
    async binding(maxId: string) {
      const rows = await db.select({
        userId: users.id, accountId: accounts.id, bindingId: accounts.bindingId,
        notificationsEnabled: users.notificationsEnabled, needsLogin: accounts.needsLogin,
      }).from(users).innerJoin(accounts, eq(accounts.userId, users.id))
        .where(and(eq(users.maxId, maxId), eq(accounts.provider, 'gmail'), isNotNull(accounts.linkId))).limit(2);
      if (rows.length > 1) throw new Error('Неоднозначная привязка Gmail');
      return rows[0];
    },
  };
}
