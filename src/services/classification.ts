import type { Category, MailMetadata } from '../../shared/types/mail.js';

export type Classify = (mail: MailMetadata) => Promise<Category>;
