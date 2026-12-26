export const categories = ['dean', 'education', 'events', 'lms', 'other'] as const;
export type Category = typeof categories[number];

export const categoryNames = {
  dean: 'Деканат и приказы',
  education: 'Учёба и лабы',
  events: 'Мероприятия',
  lms: 'Уведомления LMS',
  other: 'Прочее',
} as const satisfies Record<Category, string>;

export type MailCategory = {
  category: Category;
  automaticCategory: Category;
  categorySource: 'manual' | 'auto';
};

export interface MailMetadata extends Partial<MailCategory> {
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
