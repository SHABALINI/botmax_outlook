export const categories = ['dean', 'education', 'events', 'lms', 'other'] as const;
export type Category = typeof categories[number];

export interface MailMetadata {
  externalId: string;
  sender: string;
  subject: string;
  receivedAt: string;
  unread?: boolean;
}

export type MailAccount = { email: string };
export type MailPage = { messages: MailMetadata[]; nextPageToken?: string };
export type MailDetail = MailMetadata & { text: string };
export type MailError = { error: string };
