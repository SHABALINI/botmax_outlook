import { eq, gt, inArray, sql } from 'drizzle-orm';
import { categories, type MailMetadata } from '../../shared/types/mail.js';
import { categoryFields, classify } from '../services/classification.js';
import type { Database, Transaction } from './links.js';
import { messages } from './schema.js';

const batchSize = 250;
export const categoryColumns = { category: messages.category, categoryOverride: messages.categoryOverride };

export async function saveMessages(tx: Transaction, accountId: string, items: MailMetadata[], source: 'list' | 'history') {
  const results = new Map<string, ReturnType<typeof categoryFields>>();
  const unique = new Map(items.map(item => [item.externalId, item]));
  const ids = [...unique.keys()].sort();
  const enqueue = source === 'history';
  for (let i = 0; i < ids.length; i += batchSize) {
    const rows = await tx.insert(messages).values(ids.slice(i, i + batchSize).map(externalId => {
      const item = unique.get(externalId)!;
      return { accountId, externalId, sender: item.sender, subject: item.subject,
        receivedAt: new Date(item.receivedAt), category: classify(item), notifyPending: enqueue };
    })).onConflictDoUpdate({
      target: [messages.accountId, messages.externalId],
      // Только History может поставить ранее просмотренное письмо в очередь.
      // Не сбрасываем попытки, срок повтора, подтверждение или ручную категорию.
      set: {
        sender: sql`excluded.sender`, subject: sql`excluded.subject`, category: sql`excluded.category`,
        ...(enqueue && { notifyPending: sql`${messages.notifyPending} OR
          (${messages.notifiedAt} IS NULL AND ${messages.deliveryAttempts} = 0)` }),
      },
    }).returning({ externalId: messages.externalId, ...categoryColumns });
    for (const row of rows) results.set(row.externalId, categoryFields(row));
  }
  return items.map(item => ({ ...item, ...results.get(item.externalId)! }));
}

// После миграции читаем только локальные заголовки. Каждая порция атомарна и допускает повтор.
export async function recalculateCategories(db: Database) {
  let last: string | undefined;
  let changed = 0;
  do {
    const after: string | undefined = last;
    const batch = await db.transaction(async tx => {
      const rows = await tx.select({ id: messages.id, sender: messages.sender, subject: messages.subject,
        category: messages.category }).from(messages).where(after ? gt(messages.id, after) : undefined)
        .orderBy(messages.id).limit(batchSize).for('update');
      const changes = rows.map(row => ({ ...row, next: classify(row) })).filter(row => row.next !== row.category);
      for (const category of categories) {
        const ids = changes.filter(row => row.next === category).map(row => row.id);
        if (ids.length) await tx.update(messages).set({ category }).where(inArray(messages.id, ids));
      }
      return { last: rows.at(-1)?.id, changed: changes.length };
    });
    changed += batch.changed;
    last = batch.last;
  } while (last);
  return changed;
}
