import type { MailAccount, MailMetadata } from '../../shared/types/mail.js';

// Один экземпляр работает с одним авторизованным аккаунтом.
export interface MailProvider {
  profile(): Promise<MailAccount>;
  metadata(externalId: string): Promise<MailMetadata>;
  list(input: { cursor?: string; pageToken?: string }): Promise<{
    messages: MailMetadata[];
    nextPageToken?: string;
    nextCursor?: string;
  }>;
  getPlainText(externalId: string): Promise<string>;
}
