import type { MailAccount, MailMetadata } from '../../shared/types/mail.js';

// Один экземпляр работает с одним авторизованным аккаунтом.
export interface MailProvider {
  currentCursor(): Promise<string>;
  changes(cursor: string, signal: AbortSignal): Promise<{
    cursor: string; messages: MailMetadata[]; reset?: boolean;
  }>;
  profile(): Promise<MailAccount>;
  metadata(externalId: string): Promise<MailMetadata>;
  list(input: { cursor?: string; pageToken?: string }): Promise<{
    messages: MailMetadata[];
    nextPageToken?: string;
    nextCursor?: string;
  }>;
  markRead(externalId: string): Promise<void>;
  getPlainText(externalId: string): Promise<string>;
}
