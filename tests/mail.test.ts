import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import type { Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { createApp } from '../src/app.js';
import { tokenVault } from '../src/auth/tokens.js';
import { Sessions } from '../src/auth/sessions.js';
import { googleAccess, localOrigin } from '../src/auth/oauth.js';
import { decodeHeader, readText } from '../src/providers/mime.js';
import { mailRouter } from '../src/routes/mail.js';
import { connectDatabase } from '../src/database/client.js';
import { mailStore } from '../src/database/mail.js';
import { users, messages, linkRequests, accounts } from '../src/database/schema.js';

const config = {
  GOOGLE_CLIENT_ID: 'fixture', GOOGLE_CLIENT_SECRET: 'fixture',
  GOOGLE_REDIRECT_URI: localOrigin + '/auth/google/callback',
  TOKEN_ENCRYPTION_KEY: 'aa'.repeat(32), SESSION_SECRET: 's'.repeat(32),
  DATABASE_URL: 'postgresql://localhost/test', PORT: '3000' as const, PUBLIC_BASE_URL: '',
};

test('AES-GCM: случайный IV, проверка тега, шифротекста и владельца', () => {
  const vault = tokenVault(config.TOKEN_ENCRYPTION_KEY);
  const encrypted = vault.encrypt('секрет', 'one');
  assert.notEqual(encrypted, vault.encrypt('секрет', 'one'));
  assert.equal(vault.decrypt(encrypted, 'one'), 'секрет');
  assert.throws(() => vault.decrypt(encrypted, 'two'));
  for (const offset of [0, 12, 28]) {
    const bytes = Buffer.from(encrypted, 'base64url');
    bytes[offset] = bytes[offset]! ^ 1;
    assert.throws(() => vault.decrypt(bytes.toString('base64url'), 'one'));
  }
});

test('OAuth: только три scope, offline и PKCE S256', () => {
  const query = new URL(googleAccess(config).url('state', 'verifier')).searchParams;
  assert.equal(query.get('access_type'), 'offline');
  assert.equal(query.get('response_type'), 'code');
  assert.equal(query.get('code_challenge_method'), 'S256');
  assert.equal(query.get('scope'), 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.modify');
});

test('state привязан к сессии, одноразовый и истекает за 10 минут', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100 });
  const sessions = new Sessions(config.SESSION_SECRET);
  const req = { headers: {} } as Request;
  const res = { cookie(name: string, id: string) { req.headers.cookie = name + '=' + id; } } as Response;
  const first = sessions.issue(req, res);
  assert.equal(sessions.consume({ headers: {} } as Request, first.state), undefined);
  assert.equal(sessions.consume(req, 'wrong'), undefined);
  assert.equal(sessions.consume(req, first.state), first.verifier);
  assert.equal(sessions.consume(req, first.state), undefined);
  const second = sessions.issue(req, res);
  t.mock.timers.tick(600000);
  assert.equal(sessions.consume(req, second.state), undefined);
});

const data = (str: string) => Buffer.from(str).toString('base64url');
test('синтетическое MIME: вложенные части, русский текст, пропуск файлов, HTML и charset', async () => {
  const load = async () => { throw new Error('Файл не нужен'); };
  const html = { mimeType: 'text/html', body: { data: data('<style>bad</style><p>Почта &amp; MAX</p>') } };
  const plain = { mimeType: 'text/plain', body: { data: data('Привет 👋') } };
  assert.equal(await readText({ mimeType: 'multipart/mixed', parts: [
    { mimeType: 'text/plain', filename: 'file.txt', body: { attachmentId: 'file' } },
    { mimeType: 'multipart/alternative', parts: [html, plain] },
  ] }, load), 'Привет 👋');
  assert.equal(await readText(html, load), 'Почта & MAX');
  assert.equal(await readText({ mimeType: 'text/plain', headers: [{ name: 'Content-Type',
    value: 'text/plain; charset=windows-1251' }], body: { attachmentId: 'text' } },
    async () => Buffer.from([0xdf]).toString('base64url')), 'Я');
  assert.equal(decodeHeader('=?utf-8?B?0KLQtdC80LA=?='), 'Тема');
});

test('HTTP и PostgreSQL с имитацией Google: изоляция, дедупликация, повторный вход и CSRF', {
  skip: !process.env.TEST_DATABASE_URL,
}, async t => {
  const { db, pool } = connectDatabase(process.env.TEST_DATABASE_URL!);
  const store = mailStore(db);
  const prefix = crypto.randomUUID();
  const owners = new Set<string>();
  let revoked = '';
  let expired = false;
  let googleCalls = 0;
  const marked: string[] = [];
  const router = mailRouter(store, config, {
    url: state => '/fixture?state=' + state,
    async exchange(code) {
      return { subject: prefix + code[0], email: code[0] + '@example.invalid',
        refresh: code.length === 1 ? 'fixture-' + code : undefined };
    },
    async revoke(refresh) { revoked = refresh; return true; },
    mailbox(refresh) {
      googleCalls++;
      const metadata = async (externalId: string) => ({
        externalId, subject: 'Тест', sender: 'Тест', receivedAt: new Date().toISOString(),
      });
      return {
        changes: async cursor => ({ cursor, messages: [] }),
        currentCursor: async () => '100',
        profile: async () => ({ email: 'test@example.invalid' }), metadata,
        async list({ pageToken }) {
          googleCalls++;
          if (pageToken === 'categories') {
            return { messages: ['z', 'shared'].map(externalId => ({ externalId, sender: 'news@lms.example.invalid',
              subject: 'Лабораторная', unread: externalId === 'z', receivedAt: new Date(0).toISOString() })),
              nextPageToken: 'more' };
          }
          if (expired) throw { response: { status: 400, data: { error: 'invalid_grant' } } };
          return { messages: [await metadata(refresh.slice(-1) + (pageToken ?? ''))], nextPageToken: 'next' };
        },
        async markRead(id) {
          if (id === 'legacy') throw { response: { status: 403, data: { error: {
            details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }],
          } } } };
          marked.push(id);
        },
        async getPlainText() { googleCalls++; return 'Синтетическое письмо'; },
      };
    },
  });
  await using server = createApp(undefined, router).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;
  async function call(path: string, cookie = '', headers: Record<string, string> = {}, payload?: object | string, method?: string) {
    const req = request({ host: '127.0.0.1', port, path,
      method: method ?? (payload || path.endsWith('disconnect') ? 'POST' : 'GET'),
      headers: { Host: 'localhost:3000', cookie, ...headers } });
    req.end(typeof payload === 'string' ? payload : payload && JSON.stringify(payload));
    const [res] = await once(req, 'response');
    let body = '';
    for await (const chunk of res) body += chunk;
    return { status: res.statusCode, body, location: res.headers.location,
      cookie: res.headers['set-cookie']?.[0]?.split(';')[0] };
  }
  async function login(code: string) {
    const start = await call('/auth/google');
    const callback = '/auth/google/callback?' + start.location.split('?')[1] + '&code=' + code;
    assert.equal((await call(callback)).location, '/mail?error=state');
    const result = await call(callback, start.cookie);
    assert.equal(result.location, '/mail');
    assert.notEqual(result.cookie, start.cookie);
    assert.equal((await call(callback, start.cookie)).location, '/mail?error=state');
    const owner = await store.connect(prefix + code[0], code[0] + '@example.invalid');
    assert.ok(owner);
    owners.add(owner.userId);
    return { cookie: result.cookie, owner };
  }
  try {
    for (const path of ['/api/account', '/api/messages', '/api/messages/a', '/auth/google/disconnect']) {
      assert.equal((await call(path)).status, 401);
    }
    assert.equal((await call('/mail', '', { Host: 'example.invalid' })).status, 404);
    assert.match((await call('/mail')).body, /data-mode="gmail"/);
    const start = await call('/auth/google');
    assert.equal((await call('/auth/google/callback?' + start.location.split('?')[1] +
      '&error=access_denied', start.cookie)).location, '/mail?error=denied');
    const a = await login('a');
    const b = await login('b');
    const again = await login('a-again');
    assert.deepEqual(a.owner, again.owner);
    assert.equal(await store.account({ ...a.owner, userId: b.owner.userId }), undefined);
    for (const cookie of [a.cookie, again.cookie, b.cookie]) {
      const page = await call('/api/messages', cookie);
      assert.equal(page.status, 200);
      assert.ok(!page.body.includes('fixture-'));
    }
    assert.equal((await db.select().from(messages).where(eq(messages.accountId, a.owner.accountId))).length, 1);
    assert.equal((await call('/api/messages/a', b.cookie)).status, 404);
    assert.equal((await call('/api/messages/a', a.cookie)).status, 200);
    assert.equal((await call('/api/messages?accountId=' + a.owner.accountId, b.cookie)).status, 400);
    assert.match((await call('/api/messages?pageToken=next', b.cookie)).body, /bnext/);
    const links = store.links(config.SESSION_SECRET);
    const settings = async (cookie: string) => JSON.parse((await call('/api/max', cookie)).body);
    const prefs = (await settings(a.cookie)).preferencesKey;
    assert.ok(prefs && prefs === (await settings(again.cookie)).preferencesKey);
    assert.notEqual(prefs, (await settings(b.cookie)).preferencesKey);
    const saved = (token: string, ids: string[]) => call('/api/messages/saved', a.cookie,
      { Origin: localOrigin, 'Content-Type': 'application/json', 'X-CSRF-Token': token }, { ids });
    assert.equal((await saved('wrong', ['a'])).status, 403);
    const token = (await settings(a.cookie)).csrf;
    assert.equal((await saved(token, ['!'])).status, 400);
    const items = JSON.parse((await saved(token, ['a', 'b', 'a'])).body).messages;
    assert.equal(items.length, 1);
    assert.equal(items[0].externalId, 'a');
    assert.equal(items[0].text, undefined);
    await t.test('Прочтение — только POST владельца, отказ для старого разрешения', async () => {
      const headers = { Origin: localOrigin, 'Content-Type': 'application/json', 'X-CSRF-Token': token };
      const read = (id: string, body = {}, auth = headers) => call('/api/messages/' + id + '/read', a.cookie, auth, body);
      assert.deepEqual(marked, []);
      assert.equal((await read('a', {}, { ...headers, Origin: 'https://example.invalid' })).status, 403);
      assert.equal((await read('a', {}, { ...headers, 'X-CSRF-Token': 'wrong' })).status, 403);
      assert.equal((await read('b')).status, 404);
      assert.equal((await read('a', { removeLabelIds: ['INBOX'] })).status, 400);
      assert.deepEqual(marked, []);
      assert.deepEqual(JSON.parse((await read('a')).body), { externalId: 'a', unread: false });
      assert.deepEqual(marked, ['a']);
      await store.save(a.owner, [{ externalId: 'legacy', subject: 'Тест', sender: 'Тест', receivedAt: new Date().toISOString() }]);
      assert.equal((await read('legacy')).status, 409);
      assert.equal((await call('/api/messages/legacy', a.cookie)).status, 200);
    });
    await t.test('Категории HTTP — владелец, Origin, CSRF, строгий JSON, ручной other и сброс', async () => {
      const headers = { Origin: localOrigin, 'Content-Type': 'application/json', 'X-CSRF-Token': token };
      const patch = (body: object | string, id = 'shared', cookie = a.cookie, auth = headers) =>
        call('/api/messages/' + id + '/category', cookie, auth, body, 'PATCH');
      const list = async (cookie: string) => JSON.parse((await call('/api/messages?pageToken=categories', cookie)).body);
      const auto = { externalId: 'shared', category: 'lms', automaticCategory: 'lms', categorySource: 'auto' };
      const manual = { ...auto, category: 'other', categorySource: 'manual' };
      const page = await list(a.cookie);
      assert.equal(page.nextPageToken, 'more');
      assert.deepEqual(page.messages.map((m: { externalId: string; unread: boolean }) => [m.externalId, m.unread]),
        [['z', true], ['shared', false]]);
      assert.equal(page.messages[1].category, 'lms');
      assert.equal(page.messages[1].categorySource, 'auto');
      await list(b.cookie);
      const changes = { category: 'other' };
      const count = googleCalls;
      assert.equal((await patch(changes, 'shared', '')).status, 401);
      assert.equal((await patch(changes, 'shared', b.cookie)).status, 403);
      assert.equal((await patch(changes, 'shared', a.cookie, { ...headers, Origin: 'https://example.invalid' })).status, 403);
      assert.equal((await patch(changes, 'shared', a.cookie, { ...headers, 'X-CSRF-Token': '' })).status, 403);
      for (const body of [{}, [], '{', { category: 2 }, { category: 'work' }, { category: 'x'.repeat(1024) },
        { ...changes, userId: 'x' }, { ...changes, accountId: 'x' }, { ...changes, maxId: 'x' }]) {
        assert.equal((await patch(body)).status, 400);
      }
      assert.equal((await patch(changes, '!')).status, 400);
      const foreign = await patch(changes, 'b');
      assert.equal(foreign.status, 404);
      assert.deepEqual(foreign, await patch(changes, 'unknown'));
      assert.equal(await store.setCategory({ ...a.owner, userId: b.owner.userId }, 'shared', 'events'), undefined);
      for (let i = 0; i < 2; i++) {
        const result = await patch(changes);
        assert.equal(result.status, 200);
        assert.deepEqual(JSON.parse(result.body), manual);
      }
      assert.equal(googleCalls, count);
      assert.equal((await list(b.cookie)).messages[1].categorySource, 'auto');
      assert.equal((await list(again.cookie)).messages[1].category, 'other');
      const detail = JSON.parse((await call('/api/messages/shared', a.cookie)).body);
      const metadata = JSON.parse((await saved(token, ['shared'])).body).messages[0];
      assert.deepEqual(detail, { ...metadata, text: 'Синтетическое письмо' });
      assert.deepEqual(metadata, { ...manual, sender: 'news@lms.example.invalid', subject: 'Лабораторная',
        receivedAt: new Date(0).toISOString() });
      const beforeReset = googleCalls;
      assert.deepEqual(JSON.parse((await patch({ category: null })).body), auto);
      assert.equal(googleCalls, beforeReset);
      assert.equal((await list(a.cookie)).messages[1].categorySource, 'auto');
      const rows = await db.select().from(messages).where(eq(messages.accountId, a.owner.accountId));
      assert.ok(rows.every(row => !row.notifyPending && !row.deliveryAttempts && !row.notifiedAt));
    });
    await t.test('Согласие на DeepSeek по ящику, отзыв, кэш и свои письма (имитация ProxyAPI)', async t => {
      const oldKey = process.env.PROXYAPI_API_KEY;
      process.env.PROXYAPI_API_KEY = 'fixture';
      t.after(() => {
        if (oldKey === undefined) delete process.env.PROXYAPI_API_KEY;
        else process.env.PROXYAPI_API_KEY = oldKey;
      });
      let calls = 0;
      t.mock.method(globalThis, 'fetch', async () => {
        calls++;
        return Response.json({ choices: [{ message: { content: '[0]' } }] });
      });
      const headers = { Origin: localOrigin, 'Content-Type': 'application/json', 'X-CSRF-Token': token };
      const consent = (value: boolean) => call('/api/ai/consent', a.cookie, headers, { consent: value });
      const list = async (cookie: string) => JSON.parse((await call('/api/messages', cookie)).body).messages[0];
      const sort = (id: string) => call('/api/ai/sort', a.cookie, headers, { ids: [id],
        groups: ['work', 'other'].map(id => ({ id, name: id, words: [], description: '' })) });
      assert.equal((await settings(a.cookie)).aiEnabled, false);
      assert.equal((await sort('a')).status, 403);
      await list(a.cookie);
      assert.equal(calls, 0);
      assert.equal((await call('/api/ai/consent', b.cookie, headers, { consent: true })).status, 403);
      assert.equal((await consent(true)).status, 200);
      assert.equal((await settings(again.cookie)).aiEnabled, true);
      assert.equal((await settings(b.cookie)).aiEnabled, false);
      assert.equal((await list(b.cookie)).category, 'other');
      assert.equal((await list(a.cookie)).category, 'dean');
      assert.equal((await list(a.cookie)).category, 'dean');
      assert.equal((await sort('b')).status, 404);
      assert.equal(calls, 1);
      assert.deepEqual(JSON.parse((await sort('a')).body).results, [{ id: 'a', category: 'work' }]);
      assert.equal((await consent(false)).status, 200);
      assert.equal((await sort('a')).status, 403);
      await call('/api/messages?pageToken=after', a.cookie);
      assert.equal((await list(a.cookie)).category, 'dean');
      assert.equal(calls, 2);
    });
    const post = async (cookie: string, body: object, token?: string, origin = localOrigin) =>
      call('/api/max', cookie, { Origin: origin, 'Content-Type': 'application/json',
        'X-CSRF-Token': token ?? (await settings(cookie)).csrf }, body);
    const preview = (code: string) => ({ action: 'preview', code });
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    const old = await links.issue(first);
    await assert.rejects(links.issue(first));
    await db.update(linkRequests).set({ issuedAt: new Date(0) }).where(eq(linkRequests.maxId, first));
    const code = await links.issue(first);
    assert.equal((await post(a.cookie, preview(old))).status, 409);
    assert.equal((await post(a.cookie, preview(code), 'wrong')).status, 403);
    assert.equal((await post(a.cookie, preview(code), undefined, 'https://example.invalid')).status, 403);
    assert.equal((await post(a.cookie, { ...preview(code), maxId: second })).status, 400);
    assert.equal((await post(a.cookie, preview(code), (await settings(b.cookie)).csrf)).status, 403);
    const checked = await post(a.cookie, preview(code));
    assert.equal(checked.status, 200);
    assert.equal(JSON.parse(checked.body).maxId, first);
    assert.equal((await settings(a.cookie)).enabled, false);
    assert.equal((await post(b.cookie, preview(code))).status, 409);
    const accept = { action: 'confirm', ticket: JSON.parse(checked.body).ticket, consent: true };
    assert.equal((await post(b.cookie, accept)).status, 409);
    assert.equal((await post(again.cookie, accept)).status, 409);
    assert.equal((await post(a.cookie, { ...accept, consent: false })).status, 400);
    const race = await Promise.all([post(a.cookie, accept), post(a.cookie, accept)]);
    assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
    assert.equal((await settings(a.cookie)).enabled, true);
    assert.equal((await store.account(a.owner))?.syncCursor, '100');
    await assert.rejects(links.issue(first));
    const expiredCode = await links.issue(second);
    await db.update(linkRequests).set({ expiresAt: new Date(0) }).where(eq(linkRequests.maxId, second));
    assert.equal((await post(b.cookie, preview(expiredCode))).status, 409);
    const another = await links.issue(second);
    assert.equal((await post(a.cookie, preview(another))).status, 409);
    assert.equal((await post(b.cookie, preview(another))).status, 200);
    await links.unlink(first);
    assert.equal((await settings(a.cookie)).maxId, null);
    assert.equal((await post(a.cookie, accept)).status, 409);
    assert.equal((await call('/api/messages', a.cookie)).status, 200);
    const againCode = await links.issue(first);
    const next = await post(a.cookie, preview(againCode));
    assert.equal((await post(a.cookie, { ...accept, ticket: JSON.parse(next.body).ticket })).status, 200);
    const { linkId } = await settings(a.cookie);
    assert.equal((await post(b.cookie, { action: 'unlink', linkId })).status, 409);
    assert.equal((await post(a.cookie, { action: 'pause', linkId })).status, 200);
    assert.equal((await post(a.cookie, { action: 'resume', linkId })).status, 409);
    assert.equal((await post(a.cookie, { action: 'resume', linkId: (await settings(a.cookie)).linkId })).status, 200);
    await db.update(accounts).set({ attempts: 5 }).where(eq(accounts.id, b.owner.accountId));
    assert.equal((await post(b.cookie, preview(another))).status, 429);
    const path = '/auth/google/disconnect';
    assert.equal((await call(path, a.cookie)).status, 403);
    const csrf = JSON.parse((await call('/api/max', a.cookie)).body).csrf;
    assert.equal((await call(path, a.cookie, { Origin: localOrigin, 'X-Mail-Action': 'disconnect' })).status, 403);
    assert.equal((await call(path, a.cookie, { Origin: localOrigin, 'X-Mail-Action': 'disconnect', 'X-CSRF-Token': csrf })).status, 200);
    assert.equal(revoked, 'fixture-a');
    assert.equal((await db.select().from(users).where(eq(users.maxId, first))).length, 0);
    assert.equal((await db.select().from(messages).where(eq(messages.accountId, a.owner.accountId))).length, 0);
    assert.equal(await store.account(a.owner), undefined);
    assert.equal((await call('/api/account', again.cookie)).status, 401);
    assert.equal((await call('/api/account', b.cookie)).status, 200);
    expired = true;
    assert.equal((await call('/api/messages', b.cookie)).status, 401);
    assert.equal((await call('/api/account', b.cookie)).status, 401);
    await store.remove(b.owner);
    assert.equal((await db.select().from(linkRequests).where(eq(linkRequests.maxId, second))).length, 0);
  } finally {
    for (const id of owners) await db.delete(users).where(eq(users.id, id));
    await pool.end();
  }
});

test('googleapis с синтетическим HTTP: профиль, только метаданные для INBOX, тело по запросу', async () => {
  const { gmail } = await import('googleapis/build/src/apis/gmail/index.js');
  const { GmailProvider } = await import('../src/providers/gmail.js');
  const calls: URL[] = [];
  let modification: unknown;
  const api = gmail({ version: 'v1', fetchImplementation: async (input, init) => {
    const url = new URL(input instanceof globalThis.Request ? input.url : String(input));
    calls.push(url);
    if (url.pathname.endsWith('/modify')) {
      modification = { method: init?.method, body: JSON.parse(String(init?.body)) };
      return Response.json({ id: 'a' });
    }
    if (url.pathname.endsWith('/profile')) return Response.json({ emailAddress: 'test@example.invalid' });
    if (url.pathname.endsWith('/messages')) return Response.json({ messages: [{ id: 'a' }], nextPageToken: 'two' });
    if (url.searchParams.get('format') === 'metadata') return Response.json({
      internalDate: '1660000000000', labelIds: ['INBOX', 'UNREAD'], payload: { headers: [{ name: 'From', value: 'Тест' }] },
    });
    return Response.json({ payload: { mimeType: 'text/plain', body: { data: data('Здравствуйте') } } });
  } });
  const provider = new GmailProvider(api);
  assert.equal((await provider.profile()).email, 'test@example.invalid');
  const result = await provider.list({ pageToken: 'one' });
  assert.equal(result.messages[0]?.subject, '(Без темы)');
  assert.equal(result.messages[0]?.sender, 'Тест');
  assert.equal(result.messages[0]?.unread, true);
  assert.equal(result.nextPageToken, 'two');
  assert.equal(calls.length, 3);
  assert.equal(calls[1]?.searchParams.get('maxResults'), '10');
  assert.equal(calls[1]?.searchParams.get('labelIds'), 'INBOX');
  assert.equal(calls[1]?.searchParams.get('pageToken'), 'one');
  assert.deepEqual(calls[2]?.searchParams.getAll('metadataHeaders'), ['From', 'Subject']);
  assert.equal(await provider.getPlainText('a'), 'Здравствуйте');
  assert.equal(calls[3]?.searchParams.get('format'), 'full');
  assert.equal(modification, undefined);
  await provider.markRead('a');
  assert.equal(calls[4]?.pathname, '/gmail/v1/users/me/messages/a/modify');
  assert.deepEqual(modification, { method: 'POST', body: { removeLabelIds: ['UNREAD'] } });
});
