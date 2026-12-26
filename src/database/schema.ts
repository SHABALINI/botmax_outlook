import { boolean, index, integer, pgEnum, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { categories } from '../../shared/types/mail.js';

export const category = pgEnum('category', categories);

export const users = pgTable('users', {
  id: uuid().defaultRandom().primaryKey(),
  maxId: text('max_id').unique(),
  notificationsEnabled: boolean('notifications_enabled').notNull().default(false),
});

export const accounts = pgTable('accounts', {
  id: uuid().defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  provider: text().notNull(),
  subject: text().notNull(),
  email: text().notNull(),
  encryptedRefreshToken: text('encrypted_refresh_token').notNull(),
  linkId: uuid('link_id'),
  bindingId: uuid('binding_id').defaultRandom().notNull(),
  attemptWindow: timestamp('attempt_window', { withTimezone: true }),
  attempts: integer().notNull().default(0),
  syncFailures: integer('sync_failures').notNull().default(0),
  syncAfter: timestamp('sync_after', { withTimezone: true }),
  aiEnabled: boolean('ai_enabled').notNull().default(false),
  needsLogin: boolean('needs_login').notNull().default(false),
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
  aiClassified: boolean('ai_classified').notNull().default(false),
  categoryOverride: category('category_override'),
  notifyPending: boolean('notify_pending').notNull().default(false),
  deliveryAttempts: integer('delivery_attempts').notNull().default(0),
  retryAt: timestamp('retry_at', { withTimezone: true }),
  notifiedAt: timestamp('notified_at', { withTimezone: true }),
}, table => [
  unique().on(table.accountId, table.externalId),
  index('inbox_idx').on(table.accountId, table.receivedAt),
]);

export const linkRequests = pgTable('link_requests', {
  maxId: text('max_id').primaryKey(),
  digest: text().notNull().unique(),
  issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  accountId: uuid('account_id').references(() => accounts.id, { onDelete: 'cascade' }),
  confirmation: text().unique(),
});

// Только одноразовые отпечатки, без параметров запуска и идентификаторов MAX.
export const maxLaunches = pgTable('max_launches', {
  fingerprint: text().primaryKey(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, table => [index('max_launch_expiry_idx').on(table.expiresAt)]);
