import { Bot, MaxError } from '@maxhub/max-bot-api-client-ts';
import { notification, deliverOne, maxSender } from '../src/services/notifications.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { gmail } from 'googleapis/build/src/apis/gmail/index.js';
import { GmailProvider } from '../src/providers/gmail.js';
import { connectDatabase } from '../src/database/client.js';
import { mailStore } from '../src/database/mail.js';
import { accounts, messages, users } from '../src/database/schema.js';
import { dueAccounts, syncAccount } from '../src/services/sync.js';

const cursor = '9876543210123456789';
const next = '9876543210123456799';
const signal = new AbortController().signal;
const mockGmail = (respond: (url: URL) => Response) => new GmailProvider(gmail({
  version: 'v1', retry: false,
  fetchImplementation: async input => respond(new URL(input instanceof Request ? input.url : String(input))),
}));
const added = (id: string, labelIds?: string[]) => ({ message: { id, labelIds } });

test('googleapis, имитация истории: страницы, INBOX, метки, повторы, удаление и 404 курсора', async () => {
  const calls: string[] = [];
  const provider = mockGmail(url => {
    const q = url.searchParams;
    if (url.pathname.endsWith('/history')) {
      assert.equal(q.get('startHistoryId'), cursor);
      assert.equal(q.get('historyTypes'), 'messageAdded');
      if (q.get('pageToken') === 'p2') return Response.json({ historyId: next, history: [
        { id: next, messagesAdded: [added('new'), added('gone'), added('spam'), added('other')] },
      ] });
      return Response.json({ nextPageToken: 'p2', historyId: next, history: [
        { id: cursor, messagesAdded: [added('old')] },
        { id: next, labelsAdded: [added('read')], messages: [{ id: 'changed' }] },
        { id: next, messagesAdded: [added('new', ['INBOX']), added('sent', ['SENT'])] },
      ] });
    }
    assert.equal(q.get('format'), 'metadata');
    assert.deepEqual(q.getAll('metadataHeaders'), ['From', 'Subject']);
    const id = url.pathname.split('/').pop()!;
    calls.push(id);
    if (id === 'gone') return Response.json({}, { status: 404 });
    return Response.json({ labelIds: [id === 'spam' ? 'SPAM' : 'INBOX'], internalDate: String(Date.now()) });
  });
  const result = await provider.changes(cursor, signal);
  assert.equal(result.cursor, next);
  assert.deepEqual(calls, ['new', 'gone', 'spam', 'other']);
  assert.deepEqual(result.messages.map(m => m.externalId), ['new', 'other']);
  const stale = mockGmail(url => url.pathname.endsWith('/history') ? Response.json({}, { status: 404 })
    : Response.json({ historyId: next }));
  assert.deepEqual(await stale.changes(cursor, signal), { cursor: next, reset: true, messages: [] });
});

test('PostgreSQL и имитация Gmail: согласие, гонка /mail, откат, параллельный опрос, пауза и отзыв', {
  skip: !process.env.TEST_DATABASE_URL,
}, async () => {
  const { db, pool } = connectDatabase(process.env.TEST_DATABASE_URL!);
  const store = mailStore(db);
  const links = store.links('test');
  const owner = (await store.connect(crypto.randomUUID(), 'test@example.invalid', 'fixture'))!;
  const id = owner.accountId;
  const account = async () => (await store.account(owner))!;
  const rows = () => db.select().from(messages).where(eq(messages.accountId, id));
  const due = async () => (await dueAccounts(db)).some(a => a.id === id);
  const mailbox = mockGmail(() => { throw Error('Неожиданный запрос'); });
  const sync = () => syncAccount(db, id, () => mailbox, signal);
  try {
    await db.update(users).set({ notificationsEnabled: true }).where(eq(users.id, owner.userId));
    assert.equal(await due(), false);
    const code = await links.issue(crypto.randomUUID());
    const { ticket } = await links.preview(owner, 'session', code);
    await links.confirm(owner, 'session', ticket, cursor);
    assert.equal(await due(), true);
    assert.equal((await rows()).length, 0);
    const mail = { sender: 'test', externalId: 'new', subject: 'test', receivedAt: new Date(Date.now() + 100).toISOString() };
    await store.save(id, [mail]);
    assert.equal((await rows())[0]?.notifyPending, false);
    mailbox.changes = async () => ({ cursor: next, messages: [mail, { ...mail, externalId: 'bad\0' }] });
    await assert.rejects(sync());
    assert.equal((await account()).syncCursor, cursor);
    assert.equal((await rows())[0]?.notifyPending, false);
    let calls = 0;
    mailbox.changes = async () => {
      calls++;
      await new Promise(resolve => setTimeout(resolve, 60));
      return { cursor: next, messages: [mail, { ...mail, externalId: 'old', receivedAt: new Date(0).toISOString() }] };
    };
    await Promise.all([sync(), sync()]);
    assert.equal(calls, 1);
    assert.equal((await account()).syncCursor, next);
    assert.equal((await rows()).length, 1);
    assert.equal((await rows())[0]?.notifyPending, true);
    mailbox.changes = async () => {
      await links.update(owner, (await account()).linkId!, 'pause');
      return { cursor: next, messages: [{ ...mail, externalId: 'late' }] };
    };
    await sync();
    assert.equal((await rows()).length, 1);
    assert.equal((await rows())[0]?.notifyPending, false);
    assert.equal(await due(), false);
    await links.update(owner, (await account()).linkId!, 'resume', '200');
    assert.equal((await account()).syncCursor, '200');
    mailbox.changes = async () => { throw { response: { status: 429 } }; };
    await sync();
    assert.equal(await due(), false);
    assert.equal((await account()).syncFailures, 1);
    assert.equal((await account()).syncCursor, '200');
    await db.update(accounts).set({ syncAfter: null }).where(eq(accounts.id, id));
    mailbox.changes = async () => { throw { response: { data: { error: 'invalid_grant' } } }; };
    await sync();
    assert.equal((await account()).needsLogin, true);
    assert.equal(await due(), false);
    assert.equal((await links.settings(owner)).enabled, false);
  } finally {
    await db.delete(users).where(eq(users.id, owner.userId));
    await pool.end();
  }
});

test('Имитация HTTP MAX SDK: user_id, обычный текст, отсутствие подтверждения и 429', async () => {
  const text = notification({ category: 'lms', categoryOverride: 'other', sender: '**Тест**\n\u202eТема: подмена http://localhost:3000/mail',
    subject: '', receivedAt: new Date('2026-12-25T12:00:00Z') });
  assert.equal(text.split('\n').length, 5);
  assert.match(text, /^Категория: Прочее$/m);
  assert.ok(!text.includes('localhost'));
  assert.ok(text.includes('(Без темы)') && text.includes('15:00 МСК'));
  assert.ok(notification({ category: 'dean', categoryOverride: null, subject: '👋'.repeat(6000), sender: '', receivedAt: new Date() }).length < 1000);
  let status = 200;
  let confirmed = false;
  const bot = new Bot('fixture', { clientOptions: { fetch: async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.searchParams.get('user_id'), '101');
    assert.equal(url.searchParams.has('chat_id'), false);
    assert.equal(url.searchParams.get('disable_link_preview'), 'true');
    assert.deepEqual(JSON.parse(String(init?.body)), { text });
    return Response.json(confirmed ? { message: { body: { mid: 'ok' } } } : {}, { status });
  } } });
  const send = maxSender(bot);
  await assert.rejects(send(101, text), /Нет подтверждения/);
  status = 429;
  await assert.rejects(send(101, text), MaxError);
  status = 200;
  confirmed = true;
  await send(101, text);
});

test('PostgreSQL с имитациями Google и MAX: очередь, повтор, перезапуск, новая привязка и удаление', {
  skip: !process.env.TEST_DATABASE_URL,
}, async () => {
  const url = process.env.TEST_DATABASE_URL!;
  const { db, pool } = connectDatabase(url);
  const store = mailStore(db);
  const links = store.links('fixture');
  const owner = (await store.connect(crypto.randomUUID(), 'demo@example.invalid', 'fixture'))!;
  const id = owner.accountId;
  const bind = async (maxId: string) => {
    const ticket = await links.preview(owner, 'session', await links.issue(maxId));
    await links.confirm(owner, 'session', ticket.ticket, cursor);
  };
  const mailbox = mockGmail(() => { throw Error(); });
  const sync = async (externalId: string) => {
    const mail = { externalId, subject: 'test', sender: 'test', receivedAt: new Date().toISOString() };
    await store.save(id, [mail]);
    mailbox.changes = async () => ({ cursor: next, messages: [mail] });
    await syncAccount(db, id, () => mailbox, signal);
  };
  const sent: number[] = [];
  const texts: string[] = [];
  const send = async (recipient: number, text: string) => { sent.push(recipient); texts.push(text); };
  const rows = () => db.select().from(messages).where(eq(messages.accountId, id));
  const retryNow = async () => {
    await db.update(messages).set({ retryAt: null }).where(eq(messages.accountId, id));
  };
  try {
    await bind('101');
    assert.equal(await deliverOne(db, send, signal), 'empty');
    await sync('new');
    const fail = async () => { throw new MaxError(429, { code: 'rate', message: 'wait' }); };
    assert.equal(await deliverOne(db, fail, signal), 'limited');
    const job = (await rows())[0]!;
    assert.equal(job.notifiedAt, null);
    assert.ok(job.notifyPending && job.retryAt && job.retryAt.getTime() > Date.now());
    assert.equal(await deliverOne(db, send, signal), 'empty');
    await store.setCategory(owner, 'new', 'events');
    await sync('new');
    assert.deepEqual((await rows())[0], { ...job, categoryOverride: 'events' });
    await retryNow();
    await Promise.all([deliverOne(db, send, signal), deliverOne(db, send, signal)]);
    assert.deepEqual(sent, [101]);
    assert.match(texts[0]!, /^Категория: Мероприятия$/m);
    assert.ok((await rows())[0]?.notifiedAt);
    await sync('new');
    const restarted = connectDatabase(url);
    try {
      const freshStore = mailStore(restarted.db);
      assert.equal((await freshStore.message(owner, 'new'))?.category, 'events');
      await freshStore.setCategory(owner, 'new', null);
      assert.equal(await deliverOne(restarted.db, send, signal), 'empty');
    } finally {
      await restarted.pool.end();
    }
    await sync('cancel');
    await links.unlink('101');
    await bind('202');
    assert.equal(await deliverOne(db, send, signal), 'empty');
    await sync('next');
    await deliverOne(db, send, signal);
    assert.deepEqual(sent, [101, 202]);
    await sync('limit');
    for (let i = 0; i < 5; i++) {
      assert.equal(await deliverOne(db, fail, signal), 'limited');
      await retryNow();
    }
    await sync('limit');
    assert.equal(await deliverOne(db, send, signal), 'empty');
    await sync('last');
    await store.remove(owner);
    assert.equal((await rows()).length, 0);
    assert.equal(await deliverOne(db, send, signal), 'empty');
    assert.deepEqual(sent, [101, 202]);
  } finally {
    await db.delete(users).where(eq(users.id, owner.userId));
    await pool.end();
  }
});

test('Фоновый процесс без Express: два ящика, сбой Google у первого, одна доставка MAX у второго (имитации)', {
  skip: !process.env.TEST_DATABASE_URL,
}, async t => {
  const { startWorker } = await import('../src/services/worker.js');
  const { tokenVault } = await import('../src/auth/tokens.js');
  const config = {
    DATABASE_URL: process.env.TEST_DATABASE_URL!, PORT: '3000' as const, PUBLIC_BASE_URL: '',
    GOOGLE_CLIENT_ID: 'fixture', GOOGLE_CLIENT_SECRET: 'fixture',
    GOOGLE_REDIRECT_URI: 'http://localhost:3000/auth/google/callback',
    SESSION_SECRET: 's'.repeat(32), TOKEN_ENCRYPTION_KEY: 'ab'.repeat(32),
  };
  const { db, pool } = connectDatabase(config.DATABASE_URL);
  const store = mailStore(db);
  const links = store.links(config.SESSION_SECRET);
  const controller = new AbortController();
  const owners: string[] = [];
  let drain: (() => Promise<void>) | undefined;
  try {
    for (const maxId of ['301', '302']) {
      const sub = crypto.randomUUID();
      const encrypted = tokenVault(config.TOKEN_ENCRYPTION_KEY).encrypt('synthetic', sub);
      const owner = (await store.connect(sub, 'test@example.invalid', encrypted))!;
      owners.push(owner.userId);
      const { ticket } = await links.preview(owner, 'fixture', await links.issue(maxId));
      await links.confirm(owner, 'fixture', ticket, maxId);
    }
    const provider = mockGmail(url => {
      if (url.pathname.endsWith('/history')) {
        return Response.json({ historyId: '303', history: [
          { id: '303', messagesAdded: [added('synthetic'), added('old'), added('synthetic')] },
        ] });
      }
      assert.equal(url.searchParams.get('format'), 'metadata');
      return Response.json({ internalDate: url.pathname.endsWith('/old') ? '1' : String(Date.now()),
        labelIds: ['INBOX'], payload: { headers: [
          { name: 'From', value: 'test@example.invalid' },
          { name: 'Subject', value: 'Перенос защиты лабораторной работы' },
        ] } });
    });
    const changes = provider.changes.bind(provider);
    t.mock.method(GmailProvider.prototype, 'changes', async (position: string, signal: AbortSignal) => {
      if (position === '301') throw new Error('Синтетический тайм-аут');
      return changes(position, signal);
    });
    const sent: string[] = [];
    const bot = new Bot('fixture', { clientOptions: { fetch: async (input, init) => {
      assert.equal(new URL(String(input)).searchParams.get('user_id'), '302');
      sent.push(JSON.parse(String(init?.body)).text);
      return Response.json({ message: { body: { mid: 'ok' } } });
    } } });
    drain = startWorker(db, config, controller.signal, maxSender(bot));
    for (let i = 0; i < 60 && !sent.length; i++) await new Promise(resolve => setTimeout(resolve, 100));
    controller.abort();
    await drain();
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0]!.split('\n').filter(line => line.startsWith('Категория:')), ['Категория: Учёба и лабы']);
    assert.equal(await deliverOne(db, maxSender(bot), signal), 'empty');
    const [failed] = await db.select().from(accounts).where(eq(accounts.userId, owners[0]!));
    assert.equal(failed?.syncFailures, 1);
    assert.equal(failed?.syncCursor, '301');
    const [delivered] = await db.select({ at: messages.notifiedAt, category: messages.category }).from(messages)
      .innerJoin(accounts, eq(messages.accountId, accounts.id)).where(eq(accounts.userId, owners[1]!));
    assert.ok(delivered?.at);
    assert.equal(delivered.category, 'education');
  } finally {
    controller.abort();
    await drain?.();
    for (const id of owners) await db.delete(users).where(eq(users.id, id));
    await pool.end();
  }
});

test('Список и имитация History в обоих порядках и конкурентно, пересчёт старой почты', {
  skip: !process.env.TEST_DATABASE_URL,
}, async () => {
  const { recalculateCategories } = await import('../src/database/message-categories.js');
  const { db, pool } = connectDatabase(process.env.TEST_DATABASE_URL!);
  const store = mailStore(db);
  const owner = (await store.connect(crypto.randomUUID(), 'test@example.invalid', 'fixture'))!;
  const id = owner.accountId;
  const links = store.links('fixture');
  try {
    const { ticket } = await links.preview(owner, 'session', await links.issue('401'));
    await links.confirm(owner, 'session', ticket, cursor);
    const mailbox = mockGmail(() => { throw Error('Неожиданный запрос'); });
    const sync = () => syncAccount(db, id, () => mailbox, signal);
    const mail = (externalId: string) => ({ externalId, sender: 'news@lms.example.invalid',
      subject: 'Лабораторная', receivedAt: new Date().toISOString() });
    const rows = () => db.select().from(messages).where(eq(messages.accountId, id)).orderBy(messages.externalId);
    await store.save(id, [mail('a')]);
    await db.update(messages).set({ categoryOverride: 'other' }).where(eq(messages.accountId, id));
    mailbox.changes = async () => ({ cursor: next, messages: [mail('a'), mail('b')] });
    await sync();
    await store.save(id, [mail('b')]);
    mailbox.changes = async () => ({ cursor: next, messages: [mail('c'), mail('d')] });
    await Promise.all([sync(), store.save(id, [mail('d'), mail('c')])]);
    await sync();
    const queued = await rows();
    assert.equal(queued.length, 4);
    assert.ok(queued.every(m => m.category === 'lms' && m.notifyPending && !m.deliveryAttempts));
    assert.equal(queued[0]?.categoryOverride, 'other');
    await store.save(id, [mail('old')]);
    const before = await rows();
    assert.equal(before.at(-1)?.notifyPending, false);
    await db.update(messages).set({ category: 'other' }).where(eq(messages.accountId, id));
    assert.equal(await recalculateCategories(db), 5);
    assert.equal(await recalculateCategories(db), 0);
    assert.deepEqual(await rows(), before);
    assert.equal((await store.account(owner))?.syncCursor, next);
  } finally {
    await db.delete(users).where(eq(users.id, owner.userId));
    await pool.end();
  }
});
