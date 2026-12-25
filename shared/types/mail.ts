export const categories = ['dean', 'education', 'events', 'lms', 'other'] as const;
export type Category = typeof categories[number];

export interface MailMetadata {
  externalId: string;
  sender: string;
  subject: string;
  receivedAt: string;
}
