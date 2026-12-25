import type { gmail_v1 } from 'googleapis/build/src/apis/gmail/index.js';
import type { MailProvider } from './mail-provider.js';
import { decodeHeader, header, readText } from './mime.js';

export class GmailProvider implements MailProvider {
  constructor(private api: gmail_v1.Gmail) {}

  async profile() {
    const { data } = await this.api.users.getProfile({ userId: 'me', fields: 'emailAddress' });
    if (!data.emailAddress) throw new Error('Нет адреса');
    return { email: data.emailAddress };
  }

  async list(input: { pageToken?: string }) {
    const { data } = await this.api.users.messages.list({
      userId: 'me', labelIds: ['INBOX'], maxResults: 10, fields: 'messages/id,nextPageToken',
      ...input.pageToken && { pageToken: input.pageToken },
    });
    const messages = await Promise.all((data.messages ?? []).flatMap(m => m.id ? [this.metadata(m.id)] : []));
    return { messages, ...data.nextPageToken && { nextPageToken: data.nextPageToken } };
  }

  async metadata(id: string) {
    const { data } = await this.api.users.messages.get({
      userId: 'me', id, format: 'metadata', metadataHeaders: ['From', 'Subject'],
      fields: 'internalDate,payload/headers',
    });
    return {
      externalId: id,
      sender: decodeHeader(header(data.payload, 'from')).trim() || 'Неизвестный отправитель',
      subject: decodeHeader(header(data.payload, 'subject')).trim() || '(Без темы)',
      receivedAt: new Date(Number(data.internalDate)).toISOString(),
    };
  }

  async getPlainText(id: string) {
    const { data } = await this.api.users.messages.get({ userId: 'me', id, format: 'full', fields: 'payload' });
    const text = data.payload && await readText(data.payload, async attachmentId => {
      const result = await this.api.users.messages.attachments.get({ userId: 'me', messageId: id, id: attachmentId });
      return result.data.data ?? '';
    });
    return text?.trim() || 'У письма нет доступного текста.';
  }
}
