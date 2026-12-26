import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { and, eq, gt, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { Owner } from '../auth/sessions.js';
import type { connectDatabase } from './client.js';
import { accounts, linkRequests as requests, messages, users } from './schema.js';

export type Database = ReturnType<typeof connectDatabase>['db'];
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

export const owned = (owner: Owner) => and(eq(accounts.id, owner.accountId),
  eq(accounts.userId, owner.userId), eq(accounts.provider, 'gmail'),
  owner.bindingId ? and(eq(accounts.bindingId, owner.bindingId), isNotNull(accounts.linkId),
    eq(accounts.needsLogin, false)) : undefined);

export class LinkError extends Error {
  constructor(message = 'Состояние изменилось. Обновите страницу.', readonly status = 409) { super(message); }
}

export async function cancelPending(tx: Transaction, accountId: string) {
  await tx.update(messages).set({ notifyPending: false, retryAt: null })
    .where(and(eq(messages.accountId, accountId), eq(messages.notifyPending, true)));
}

// Ответ старого OAuth-клиента не должен отключить новый вход или новую связь.
export async function pauseRevoked(tx: Transaction, account: typeof accounts.$inferSelect) {
  if (!account.linkId) return;
  const [changed] = await tx.update(accounts).set({
    needsLogin: true, syncCursor: null, initializedAt: null, linkId: randomUUID(),
  }).where(and(eq(accounts.id, account.id), eq(accounts.userId, account.userId),
    eq(accounts.linkId, account.linkId), eq(accounts.encryptedRefreshToken, account.encryptedRefreshToken)))
    .returning({ id: accounts.id });
  if (!changed) return;
  await tx.update(users).set({ notificationsEnabled: false }).where(eq(users.id, account.userId));
  await cancelPending(tx, account.id);
}

// Все изменения связи сериализуются между Express и ботом. Запросы Google идут вне блокировки.
function change<T>(db: Database, action: (tx: Transaction) => Promise<T>) {
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(41201)`);
    return action(tx);
  });
}

async function lockOwner(tx: Transaction, owner: Owner) {
  const [row] = await tx.select({ account: accounts, user: users }).from(accounts)
    .innerJoin(users, eq(users.id, accounts.userId)).where(owned(owner)).for('update');
  if (!row) throw new LinkError('Подключите Gmail.', 401);
  return row;
}

async function clear(tx: Transaction, owner: Owner, maxId: string | null) {
  await tx.delete(requests).where(or(eq(requests.accountId, owner.accountId),
    maxId ? eq(requests.maxId, maxId) : undefined));
  await cancelPending(tx, owner.accountId);
  await tx.update(accounts).set({ bindingId: randomUUID(), linkId: null, initializedAt: null, syncCursor: null, syncAfter: null,
    syncFailures: 0 }).where(owned(owner));
  await tx.update(users).set({ maxId: null, notificationsEnabled: false }).where(eq(users.id, owner.userId));
}

export function disconnect(db: Database, owner: Owner) {
  return change(db, async tx => {
    const { user } = await lockOwner(tx, owner);
    await clear(tx, owner, user.maxId);
    await tx.delete(accounts).where(owned(owner));
  });
}

export function linkStore(db: Database, secret: string) {
  const digest = (value: string) => createHmac('sha256', secret).update('max-link:' + value).digest('hex');
  const invalid = () => new LinkError('Код неверен, истёк или уже использован. Запросите /connect заново.');
  const state = () => db.select({ maxId: users.maxId, enabled: users.notificationsEnabled,
    linkId: accounts.linkId, needsLogin: accounts.needsLogin }).from(accounts)
    .innerJoin(users, eq(accounts.userId, users.id));

  return {
    async settings(owner: Owner) {
      const [row] = await state().where(owned(owner));
      if (!row) throw new LinkError();
      return { ...row, maxId: row.linkId ? row.maxId : null, enabled: !!row.linkId && row.enabled };
    },
    async status(maxId: string): Promise<string> {
      const [row] = await state().where(and(eq(users.maxId, maxId), isNotNull(accounts.linkId)));
      if (!row) return 'Gmail не привязан. Начните с /connect.';
      if (row.needsLogin) return 'Доступ Gmail истёк. Повторите вход в Gmail через /connect.';
      return row.enabled ? 'Gmail привязан. Уведомления включены.' : 'Gmail привязан. Уведомления приостановлены.';
    },
    beginMini(maxId: string, ticket: string) {
      return change(db, async tx => {
        await tx.delete(requests).where(lt(requests.expiresAt, sql`clock_timestamp()`));
        const values = { maxId, digest: digest(ticket), issuedAt: sql`clock_timestamp()`,
          expiresAt: sql`clock_timestamp() + interval '10 minutes'`, confirmation: null, accountId: null };
        await tx.insert(requests).values(values).onConflictDoUpdate({ target: requests.maxId, set: values });
      });
    },
    finishMini(maxId: string, ticket: string, subject: string, email: string, encrypted: string, cursor: string | undefined, upgradeBinding?: string) {
      return change(db, async tx => {
        const [valid] = await tx.delete(requests).where(and(eq(requests.maxId, maxId),
          eq(requests.digest, digest(ticket)), gt(requests.expiresAt, sql`clock_timestamp()`))).returning();
        if (!valid) throw invalid();
        const [existing] = await tx.select({ account: accounts, user: users }).from(accounts)
          .innerJoin(users, eq(users.id, accounts.userId))
          .where(and(eq(accounts.provider, 'gmail'), eq(accounts.subject, subject))).for('update');
        const [bound] = await tx.select().from(users).where(eq(users.maxId, maxId));
        // При расширении разрешений меняется только токен того же Gmail.
        if (upgradeBinding) {
          if (!existing || existing.user.maxId !== maxId || existing.account.bindingId !== upgradeBinding ||
              !existing.account.linkId || existing.account.needsLogin) throw invalid();
          const { userId, id: accountId, bindingId } = existing.account;
          await tx.update(accounts).set({ encryptedRefreshToken: encrypted, email }).where(eq(accounts.id, accountId));
          return { userId, accountId, bindingId, needsLogin: false, notificationsEnabled: existing.user.notificationsEnabled };
        }
        if (!cursor) throw invalid();
        if ((bound && bound.id !== existing?.user.id) ||
            (existing?.user.maxId && (existing.user.maxId !== maxId || !existing.account.needsLogin))) {
          throw new LinkError('Проверьте выбранный Gmail и текущую привязку в /status. Для смены используйте /unlink.');
        }
        const userId = existing?.user.id ?? randomUUID();
        const accountId = existing?.account.id ?? randomUUID();
        const bindingId = randomUUID();
        const fields = { email, encryptedRefreshToken: encrypted, bindingId, linkId: randomUUID(),
          initializedAt: new Date(), syncCursor: cursor, syncAfter: null, syncFailures: 0, needsLogin: false };
        if (existing) {
          await tx.delete(requests).where(eq(requests.accountId, accountId));
          await cancelPending(tx, accountId);
          await tx.update(accounts).set(fields).where(eq(accounts.id, accountId));
          await tx.update(users).set({ maxId, notificationsEnabled: true }).where(eq(users.id, userId));
        } else {
          await tx.insert(users).values({ id: userId, maxId, notificationsEnabled: true });
          await tx.insert(accounts).values({ id: accountId, userId, provider: 'gmail', subject, ...fields });
        }
        return { userId, accountId, bindingId, needsLogin: false, notificationsEnabled: true };
      });
    },
    issue(maxId: string) {
      return change(db, async tx => {
        const [bound] = await tx.select({ id: users.id }).from(users).where(eq(users.maxId, maxId));
        if (bound) throw new LinkError('Аккаунт уже связан. Проверьте /status или выполните /unlink.');
        await tx.delete(requests).where(lt(requests.expiresAt, sql`clock_timestamp()`));
        const code = randomBytes(6).toString('hex').toUpperCase();
        const values = { maxId, digest: digest(code), issuedAt: sql`clock_timestamp()`,
          expiresAt: sql`clock_timestamp() + interval '5 minutes'`, confirmation: null, accountId: null };
        const [inserted] = await tx.insert(requests).values(values).onConflictDoUpdate({
          target: requests.maxId, set: values,
          setWhere: lt(requests.issuedAt, sql`clock_timestamp() - interval '30 seconds'`),
        }).returning({ id: requests.maxId });
        if (!inserted) throw new LinkError('Новый код можно получить через 30 секунд.', 429);
        return code;
      });
    },
    async preview(owner: Owner, csrf: string, code: string) {
      const result = await change(db, async tx => {
        const { account, user } = await lockOwner(tx, owner);
        if (user.maxId) throw new LinkError('Сначала отвяжите текущий MAX.');
        const fresh = !account.attemptWindow || Date.now() - account.attemptWindow.getTime() >= 300_000;
        if (!fresh && account.attempts >= 5) throw new LinkError('Слишком много попыток. Подождите 5 минут.', 429);
        await tx.update(accounts).set({ attemptWindow: fresh ? new Date() : account.attemptWindow,
          attempts: fresh ? 1 : account.attempts + 1 }).where(owned(owner));
        const ticket = randomBytes(32).toString('base64url');
        const [row] = await tx.update(requests).set({ accountId: owner.accountId,
          confirmation: digest(csrf + ':' + ticket) }).where(and(eq(requests.digest, digest(code.toUpperCase())),
          isNull(requests.accountId), gt(requests.expiresAt, sql`clock_timestamp()`)))
          .returning({ maxId: requests.maxId });
        if (row) return { maxId: row.maxId, ticket };
      });
      if (!result) throw invalid(); // Счётчик не откатывается при неверном коде.
      return result;
    },
    confirm(owner: Owner, csrf: string, ticket: string, cursor: string) {
      return change(db, async tx => {
        const { user, account } = await lockOwner(tx, owner);
        if (user.maxId || account.linkId) throw new LinkError();
        const [row] = await tx.delete(requests).where(and(eq(requests.accountId, owner.accountId),
          eq(requests.confirmation, digest(csrf + ':' + ticket)), gt(requests.expiresAt, sql`clock_timestamp()`)))
          .returning({ maxId: requests.maxId });
        if (!row) throw invalid();
        const [taken] = await tx.select({ id: users.id }).from(users).where(eq(users.maxId, row.maxId));
        if (taken) throw new LinkError('MAX уже привязан.');
        await tx.delete(requests).where(eq(requests.accountId, owner.accountId));
        await cancelPending(tx, owner.accountId);
        await tx.update(accounts).set({ bindingId: randomUUID(), linkId: randomUUID(), initializedAt: new Date(), syncCursor: cursor,
          syncAfter: null, syncFailures: 0, needsLogin: false }).where(owned(owner));
        await tx.update(users).set({ maxId: row.maxId, notificationsEnabled: true }).where(eq(users.id, owner.userId));
      });
    },
    update(owner: Owner, linkId: string, action: 'pause' | 'resume' | 'unlink', cursor?: string) {
      return change(db, async tx => {
        const { user, account } = await lockOwner(tx, owner);
        if (account.linkId !== linkId || !user.maxId) throw new LinkError();
        if (action === 'unlink') return clear(tx, owner, user.maxId);
        const enabled = action === 'resume';
        if (enabled === user.notificationsEnabled || (enabled && (!cursor || account.needsLogin))) throw new LinkError();
        await cancelPending(tx, owner.accountId);
        await tx.update(accounts).set({ linkId: randomUUID(), syncCursor: cursor ?? null,
          initializedAt: enabled ? new Date() : null, syncAfter: null, syncFailures: 0, needsLogin: false })
          .where(owned(owner));
        await tx.update(users).set({ notificationsEnabled: enabled }).where(eq(users.id, owner.userId));
      });
    },
    unlink(maxId: string) {
      return change(db, async tx => {
        const [owner] = await tx.select({ userId: users.id, accountId: accounts.id }).from(users)
          .innerJoin(accounts, eq(users.id, accounts.userId))
          .where(and(eq(users.maxId, maxId), isNotNull(accounts.linkId))).for('update');
        if (owner) await clear(tx, owner, maxId);
        else await tx.delete(requests).where(eq(requests.maxId, maxId));
      });
    },
  };
}
