import type { MailMetadata } from '../../shared/types/mail.js';

// Один экземпляр работает с одним авторизованным аккаунтом.
export interface MailProvider {
  list(input: { cursor?: string; pageToken?: string }): Promise<{
    messages: MailMetadata[];
    nextPageToken?: string;
    nextCursor?: string;
  }>;
  getPlainText(externalId: string): Promise<string>;
}
