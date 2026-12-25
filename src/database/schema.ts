import { boolean, index, pgEnum, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { categories } from '../../shared/types/mail.js';

export const category = pgEnum('category', categories);

export const users = pgTable('users', {
  id: uuid().defaultRandom().primaryKey(),
  maxId: text('max_id').unique(),
  notificationsEnabled: boolean('notifications_enabled').notNull().default(true),
});

export const accounts = pgTable('accounts', {
  id: uuid().defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  provider: text().notNull(),
  subject: text().notNull(),
  email: text().notNull(),
  encryptedRefreshToken: text('encrypted_refresh_token').notNull(),
  syncCursor: text('sync_cursor'),
  initializedAt: timestamp('initialized_at', { withTimezone: true }),
}, table => [unique().on(table.provider, table.subject)]);

export const messages = pgTable('messages', {
  id: uuid().defaultRandom().primaryKey(),
  accountId: uuid('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  externalId: text('external_id').notNull(),
  sender: text().notNull(),
  subject: text().notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
  category: category().notNull().default('other'),
  notifyPending: boolean('notify_pending').notNull().default(false),
  notifiedAt: timestamp('notified_at', { withTimezone: true }),
}, table => [
  unique().on(table.accountId, table.externalId),
  index('inbox_idx').on(table.accountId, table.receivedAt),
]);
