import type { Category, MailMetadata } from '../../shared/types/mail.js';

export interface NotificationChannel {
  send(maxId: string, mail: MailMetadata, category: Category): Promise<void>;
}
