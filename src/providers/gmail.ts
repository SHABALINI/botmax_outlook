import type { gmail_v1 } from 'googleapis/build/src/apis/gmail/index.js';
import type { MailProvider } from './mail-provider.js';
import { decodeHeader, header, readText } from './mime.js';

function missing(error: unknown) {
  return (error as { response?: { status?: number } })?.response?.status === 404;
}

export class GmailProvider implements MailProvider {
  constructor(private api: gmail_v1.Gmail) {}

  async currentCursor() {
    const { data } = await this.api.users.getProfile({ userId: 'me', fields: 'historyId' });
    if (!data.historyId || !/^\d+$/.test(data.historyId)) throw new Error('Нет позиции Gmail');
    return data.historyId;
  }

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
    const ids = (data.messages ?? []).flatMap(m => m.id ? [m.id] : []);
    const messages = await Promise.all(ids.map(async id => {
      const { mail, labels } = await this.readMetadata(id);
      return { ...mail, unread: labels.includes('UNREAD') };
    }));
    return { messages, ...data.nextPageToken && { nextPageToken: data.nextPageToken } };
  }

  async changes(cursor: string, signal: AbortSignal) {
    const ids = new Set<string>();
    let pageToken: string | undefined;
    let next = cursor;
    do {
      signal.throwIfAborted();
      let data: gmail_v1.Schema$ListHistoryResponse;
      try {
        ({ data } = await this.api.users.history.list({
          userId: 'me', startHistoryId: cursor, historyTypes: ['messageAdded'],
          fields: 'history(id,messagesAdded(message(id,labelIds))),nextPageToken,historyId',
          ...pageToken && { pageToken },
        }, { signal }));
      } catch (error) {
        if (!missing(error)) throw error;
        return { cursor: await this.currentCursor(), messages: [], reset: true };
      }
      for (const event of data.history ?? []) {
        if (!event.id || BigInt(event.id) <= BigInt(cursor)) continue;
        for (const { message } of event.messagesAdded ?? []) {
          if (message?.id && (!message.labelIds?.length || message.labelIds.includes('INBOX'))) ids.add(message.id);
        }
      }
      pageToken = data.nextPageToken || undefined;
      if (!pageToken) {
        if (!data.historyId || BigInt(data.historyId) < BigInt(cursor)) throw new Error('Нет позиции Gmail');
        next = data.historyId;
      }
    } while (pageToken);

    const messages = [];
    for (const id of ids) {
      signal.throwIfAborted();
      try {
        const { mail, labels } = await this.readMetadata(id, signal);
        if (labels.includes('INBOX') && !labels.some(l => ['DRAFT', 'TRASH', 'SPAM'].includes(l))) messages.push(mail);
      } catch (error) {
        if (!missing(error)) throw error; // Удалённое письмо не сбрасывает курсор ящика.
      }
    }
    return { cursor: next, messages };
  }

  async metadata(id: string) {
    return (await this.readMetadata(id)).mail;
  }

  private async readMetadata(id: string, signal?: AbortSignal) {
    const { data } = await this.api.users.messages.get({
      userId: 'me', id, format: 'metadata', metadataHeaders: ['From', 'Subject'],
      fields: 'internalDate,payload/headers,labelIds',
    }, signal ? { signal } : {});
    const mail = {
      externalId: id,
      sender: decodeHeader(header(data.payload, 'from')).trim() || 'Неизвестный отправитель',
      subject: decodeHeader(header(data.payload, 'subject')).trim() || '(Без темы)',
      receivedAt: new Date(Number(data.internalDate)).toISOString(),
    };
    return { mail, labels: data.labelIds ?? [] };
  }

  async markRead(id: string) {
    await this.api.users.messages.modify({
      userId: 'me', id, fields: 'id', requestBody: { removeLabelIds: ['UNREAD'] },
    });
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
