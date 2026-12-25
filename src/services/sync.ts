import type { MailProvider } from '../providers/mail-provider.js';

export type SyncAccount = (accountId: string, provider: MailProvider) => Promise<void>;
