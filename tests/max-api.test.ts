import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { randomInt } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { users } from '../src/database/schema.js';
import { mailStore } from '../src/database/mail.js';
import { tokenVault } from '../src/auth/tokens.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { request, type Server } from 'node:http';
import { miniConfig } from '../src/auth/mini-config.js';
import { createMiniApp } from '../src/mini-app.js';
import { createDemoApp } from '../src/public-demo.js';
import { connectDatabase } from '../src/database/client.js';
import { fakeBotToken, signLaunch } from './max-fixture.js';

const origin = 'https://mail.example.invalid';
const host = new URL(origin).host;
const mini = { MAX_MINI_ORIGIN: origin, MAX_MINI_PROXY_SECRET: 'd'.repeat(64), MAX_BOT_TOKEN: fakeBotToken };
// Имитация локального TLS-прокси. Тестовые HTTP-серверы слушают только loopback.
const proxy = { 'X-Mini-Proxy': mini.MAX_MINI_PROXY_SECRET, 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '192.0.2.1' };
const testDB = { skip: !process.env.TEST_DATABASE_URL };
type Options = { cookie?: string; csrf?: string; headers?: Record<string, string>; body?: object; method?: string; omitOrigin?: boolean };
function client(server: Server) {
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return async (path: string, { cookie = '', csrf = '', headers, body, method, omitOrigin }: Options = {}) => {
    const req = request({ host: '127.0.0.1', port: address.port, path, method: method ?? (body ? 'POST' : 'GET'),
      headers: { ...proxy, Host: host, ...(!omitOrigin && { Origin: origin }), cookie, 'Content-Type': 'application/json',
        ...(csrf && { 'X-CSRF-Token': csrf }), ...headers } });
    req.end(body && JSON.stringify(body));
    const [res] = await once(req, 'response');
    const chunks: Buffer[] = [];
    for await (const chunk of res) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const encoding = res.headers['content-encoding'];
    const raw = (encoding === 'br' ? brotliDecompressSync(bytes) : encoding === 'gzip' ? gunzipSync(bytes) : bytes).toString();
    const set = res.headers['set-cookie']?.[0] ?? '';
    const data = res.headers['content-type']?.includes('application/json') ? JSON.parse(raw) : {};
    return { raw, html: res.headers['content-type']?.includes('text/html') ? raw : '', status: res.statusCode, cookie: set.split(';')[0] as string, set, data, headers: res.headers };
  };
}

test('Имитация Bridge и PostgreSQL — одноразовый вход, ротация, CSRF, истечение, лимит', testDB, async t => {
  const { db, pool } = connectDatabase(process.env.TEST_DATABASE_URL!);
  t.after(() => pool.end());
  const app = createMiniApp(db, config, mini);
  await using server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const call = client(server);
  const auth = '/api/auth/max';
  const status = '/api/auth/status';
  const logout = '/api/auth/logout';
  const body = { initData: signLaunch() };
  assert.equal((await call(status)).status, 401);
  for (const key of ['maxId', 'userId', 'initDataUnsafe']) {
    assert.equal((await call(auth, { body: { ...body, [key]: '2' } })).status, 400);
  }
  assert.equal((await call(auth, { body: { initData: signLaunch('1', { auth_date: '1' }) } })).status, 401);
  assert.equal((await call(auth, { body: { initData: body.initData + '&extra=x' } })).status, 401);
  assert.equal((await call(auth, { body, omitOrigin: true })).status, 403);
  assert.equal((await call(auth, { body, headers: { Origin: 'null' } })).status, 403);
  assert.equal((await call(auth, { body, headers: { Host: 'fake.invalid' } })).status, 404);
  const race = await Promise.all([call(auth, { body }), call(auth, { body })]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 401]);
  const first = race.find(r => r.status === 200)!;
  assert.ok(first.data.authenticated && !first.data.gmailConnected && first.data.csrf);
  for (const flag of ['__Host-', 'Secure', 'HttpOnly', 'SameSite=None', 'Partitioned', 'Max-Age=1800']) {
    assert.ok(first.set.includes(flag));
  }
  await using restarted = createMiniApp(db, config, mini).listen(0, '127.0.0.1');
  await once(restarted, 'listening');
  assert.equal((await client(restarted)(auth, { body, cookie: first.cookie })).status, 401);
  assert.equal((await call(status, { cookie: first.cookie, omitOrigin: true })).status, 200);
  const same = await call(auth, { body, cookie: first.cookie });
  assert.ok(same.data.csrf === first.data.csrf && !same.set);
  const next = await call(auth, { body: { initData: signLaunch() }, cookie: first.cookie });
  assert.ok(next.cookie && next.cookie !== first.cookie && next.data.csrf !== first.data.csrf);
  assert.equal((await call(status, { cookie: first.cookie })).status, 401);
  const cookie = next.cookie;
  assert.equal((await call(logout, { cookie, body: {} })).status, 403);
  assert.equal((await call(logout, { cookie, body: {}, csrf: 'bad' })).status, 403);
  assert.equal((await call(logout, { cookie, body: {}, csrf: next.data.csrf })).status, 200);
  assert.equal((await call(status, { cookie })).status, 401);
  assert.equal((await call(auth, { body })).status, 401);
  const fresh = await call(auth, { body: { initData: signLaunch() } });
  assert.equal(fresh.status, 200);
  for (let i = 0; i < 20; i++) await call(auth, { body: {} });
  assert.equal((await call(auth, { body })).status, 429);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(1800001);
  assert.equal((await call(status, { cookie: fresh.cookie })).status, 401);
});

const config = {
  GOOGLE_CLIENT_ID: 'fake', GOOGLE_CLIENT_SECRET: 'fake',
  GOOGLE_REDIRECT_URI: 'http://localhost:3000/auth/google/callback',
  SESSION_SECRET: 's'.repeat(32), TOKEN_ENCRYPTION_KEY: 'aa'.repeat(32),
  PORT: '3000' as const, DATABASE_URL: 'postgresql://localhost/test', PUBLIC_BASE_URL: '',
};

test('Имитации Bridge и Gmail — два владельца, почта, отзыв и изменение привязки', testDB, async t => {
  const { db, pool } = connectDatabase(process.env.TEST_DATABASE_URL!);
  const store = mailStore(db);
  const links = store.links(config.SESSION_SECRET);
  const vault = tokenVault(config.TOKEN_ENCRYPTION_KEY);
  const created: string[] = [];
  t.after(async () => {
    try {
      for (const id of created) await db.delete(users).where(eq(users.id, id));
    } finally { await pool.end(); }
  });
  async function connect(name: string) {
    const sub = crypto.randomUUID();
    const owner = await store.connect(sub, name + '@example.invalid', vault.encrypt(name, sub));
    assert.ok(owner);
    created.push(owner.userId);
    return owner;
  }
  async function bind(owner: Awaited<ReturnType<typeof connect>>, id: string) {
    const code = await links.issue(id);
    const { ticket } = await links.preview(owner, 'fixture', code);
    await links.confirm(owner, 'fixture', ticket, '100');
  }
  let revoked = false;
  const marked: string[] = [];
  let onRead: (() => Promise<void>) | undefined;
  const app = createMiniApp(db, config, mini, {
    url() { throw Error(); }, async exchange() { throw Error(); }, async revoke() { throw Error(); },
    mailbox(name) {
      const metadata = async (externalId: string) => ({ externalId, subject: 'Лабораторная',
        sender: name + '@example.invalid', receivedAt: new Date(0).toISOString() });
      return {
        metadata, async profile() { throw Error(); }, async changes() { throw Error(); },
        async currentCursor() { return '101'; },
        async list({ pageToken }) {
          if (revoked) throw { response: { status: 400, data: { error: 'invalid_grant' } } };
          return { messages: [await metadata('shared'), await metadata(name + (pageToken ?? ''))], nextPageToken: 'next' };
        },
        async markRead(id) { marked.push(name + '/' + id); },
        async getPlainText() { await onRead?.(); return 'Тест ' + name; },
      };
    },
  });
  await using server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const call = client(server);
  const login = async (id: string) => {
    const result = await call('/api/auth/max', { body: { initData: signLaunch(id) } });
    assert.equal(result.status, 200);
    return { cookie: result.cookie, csrf: result.data.csrf as string };
  };
  const status = '/api/auth/status';
  const account = '/api/account';
  const messages = '/api/messages';
  const max = '/api/max';
  const first = String(randomInt(1e9, 2e9));
  const second = String(randomInt(2e9, 3e9));
  const third = String(randomInt(3e9, 4e9));
  const empty = await login(first);
  assert.equal((await call(account, empty)).status, 409);
  assert.equal((await db.select().from(users).where(eq(users.maxId, first))).length, 0);
  const a = await connect('a');
  const b = await connect('b');
  await bind(a, first);
  await bind(b, second);
  assert.equal((await call(account, empty)).status, 401);
  const one = await login(first);
  const two = await login(second);
  assert.equal((await call(account)).status, 401);
  assert.equal((await call(account, { ...one, csrf: two.csrf })).status, 401);
  assert.equal((await call(status, { ...one, csrf: two.csrf })).status, 401);
  assert.equal((await call(account, one)).data.email, 'a@example.invalid');
  assert.equal((await call(account, two)).data.email, 'b@example.invalid');
  assert.equal((await call(messages + '?maxId=x', one)).status, 400);
  assert.equal((await call(messages, one)).data.nextPageToken, 'next');
  assert.equal((await call(messages + '?pageToken=next', one)).data.messages[1].externalId, 'anext');
  assert.equal((await call(messages, two)).status, 200);
  const detail = messages + '/shared';
  const patch = { ...one, method: 'PATCH', body: { category: 'events' } };
  assert.equal((await call(messages + '/b', one)).status, 404);
  assert.equal((await call(messages + '/b/category', patch)).status, 404);
  for (const csrf of ['', 'wrong', two.csrf]) {
    assert.equal((await call(detail + '/category', { ...patch, csrf })).status, 403);
  }
  assert.equal((await call(detail + '/category', patch)).data.categorySource, 'manual');
  const saved = await call(messages + '/saved', { ...one, body: { ids: ['shared', 'b'] } });
  assert.equal(saved.data.messages.length, 1);
  assert.equal(saved.data.messages[0].category, 'events');
  assert.equal((await call(detail, one)).data.text, 'Тест a');
  assert.equal((await call(detail, two)).data.text, 'Тест b');
  assert.deepEqual(marked, []);
  assert.equal((await call(detail + '/read', { ...one, csrf: two.csrf, body: {} })).status, 403);
  assert.equal((await call(messages + '/b/read', { ...one, body: {} })).status, 404);
  assert.equal((await call(detail + '/read', { ...one, body: {} })).data.unread, false);
  assert.deepEqual(marked, ['a/shared']);
  assert.equal((await call(detail, two)).data.categorySource, 'auto');
  assert.equal((await call(detail + '/category', { ...patch, body: { category: null } })).data.categorySource, 'auto');
  const settings = (await call(max, one)).data;
  assert.ok(settings.enabled && !('maxId' in settings));
  for (const body of [{ action: 'preview', code: 'a'.repeat(12) },
    { action: 'confirm', ticket: 'b'.repeat(43), consent: true }, { action: 'unlink', linkId: settings.linkId }]) {
    assert.equal((await call(max, { ...one, body })).status, 403);
  }
  assert.equal((await call('/auth/google/disconnect', { ...one, body: {} })).status, 404);
  const pause = { action: 'pause', linkId: settings.linkId };
  assert.equal((await call(max, { ...two, body: pause })).status, 409);
  assert.equal((await call(max, { ...one, body: pause })).status, 200);
  assert.equal((await call(status, one)).data.notificationsEnabled, false);
  assert.equal((await call(account, one)).status, 200);
  const resume = { action: 'resume', linkId: (await call(max, one)).data.linkId };
  assert.equal((await call(max, { ...one, body: resume })).status, 200);
  assert.equal((await call(status, one)).data.notificationsEnabled, true);
  const old = await login(first);
  onRead = () => links.unlink(first);
  assert.equal((await call(detail, one)).status, 401);
  onRead = undefined;
  await bind(a, third);
  assert.equal((await call(account, old)).status, 401);
  const before = await login(third);
  await links.unlink(third);
  await bind(a, third);
  assert.equal((await call(account, before)).status, 401);
  const after = await login(third);
  await store.remove(a);
  assert.equal((await call(account, after)).status, 401);
  revoked = true;
  assert.equal((await call(messages, two)).status, 401);
  assert.equal((await call(status, two)).data.needsLogin, true);
  assert.equal((await call(account, two)).status, 401);
  assert.equal((await call(detail + '/category', { ...patch, ...two })).status, 401);
  const previous = await store.account(b);
  assert.ok(previous);
  revoked = false;
  await store.connect(previous.subject, previous.email, vault.encrypt('b', previous.subject));
  assert.equal((await call(account, two)).status, 401);
  assert.equal((await call(account, await login(second))).status, 200);
});

test('Конфигурация Mini App — только полный HTTPS origin и отдельный ключ', () => {
  assert.ok(miniConfig.safeParse(mini).success);
  for (const value of ['', 'invalid', 'http://mail.example.invalid', origin + '/path', origin + '?x', origin + '#x',
    'https://*.invalid', 'https://user@example.invalid', 'https://localhost', origin + ':3000']) {
    assert.ok(!miniConfig.safeParse({ ...mini, MAX_MINI_ORIGIN: value }).success);
  }
  assert.ok(!miniConfig.safeParse({ ...mini, MAX_MINI_PROXY_SECRET: '' }).success);
});

test('Имитация HTTPS-прокси — фильтрация заголовков, закрытые пути и изоляция демо', testDB, async t => {
  const { db, pool } = connectDatabase(process.env.TEST_DATABASE_URL!);
  t.after(() => pool.end());
  await using server = createMiniApp(db, config, mini).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const call = client(server);
  const path = '/api/messages';
  for (const headers of [{ 'X-Mini-Proxy': 'x' }, { 'X-Forwarded-For': '127.0.0.1, 192.0.2.1' },
    { 'X-Forwarded-Proto': 'http' }, { 'X-Forwarded-Host': host }, { Forwarded: 'proto=https' },
    { 'X-Forwarded-Proto': 'https,http' }, { Host: 'localhost:3000' }]) {
    assert.equal((await call(path, { headers })).status, 404);
  }
  const denied = await call(path, { cookie: 'mail_session=' + 'x'.repeat(43) });
  assert.equal(denied.status, 401);
  assert.equal(denied.headers['cache-control'], 'no-store');
  assert.ok(!denied.headers['access-control-allow-origin']);
  assert.ok(denied.headers['content-security-policy'].includes("frame-ancestors 'none'"));
  assert.equal((await call(path, { headers: { Origin: 'https://fake.invalid' } })).status, 403);
  assert.equal((await call(path, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await call(path, { method: 'OPTIONS' })).status, 404);
  const home = await call('/');
  assert.equal(home.status, 200);
  assert.match(home.html, /data-mode="max"/);
  assert.ok(home.html.includes('https://st.max.ru/js/max-web-app.js'));
  assert.ok(!home.html.includes('data-mode="demo"') && !home.html.includes(mini.MAX_BOT_TOKEN));
  assert.ok(home.headers['content-security-policy'].includes('https://st.max.ru/js/max-web-app.js'));
  assert.ok(home.headers['content-security-policy'].includes('frame-ancestors https://web.max.ru'));
  for (const [path, type] of [['/', 'text/html'], ['/assets/mail.js', 'javascript'], ['/assets/mail.css', 'text/css']] as const) {
    const plain = await call(path);
    for (const encoding of ['br', 'gzip']) {
      const response = await call(path, { headers: { 'Accept-Encoding': encoding } });
      assert.equal(response.headers['content-encoding'], encoding);
      assert.ok(response.headers['content-type'].includes(type));
      assert.equal(response.raw, plain.raw);
      assert.ok(Number(response.headers['content-length']) < Buffer.byteLength(plain.raw));
    }
  }
  assert.equal((await call('/api/messages', { headers: { 'Accept-Encoding': 'br' } })).headers['content-encoding'], undefined);
  for (const path of ['/api/ai/consent', '/api/ai/sort']) {
    assert.equal((await call(path, { body: {} })).status, 401);
  }
  assert.equal((await call('/', { headers: { Host: 'fake.invalid' } })).status, 404);
  for (const url of ['/demo', '/health', '/status', '/mail', '/auth/google', '/auth/google/callback',
    '/.env', '/src/server.ts', '/package.json', '/assets/app.js', '/api/../health', '/api/messages%2Ftest']) {
    assert.equal((await call(url)).status, 404);
  }
  const auth = '/api/auth/max';
  assert.equal((await call(auth, { body: { initData: 'a'.repeat(14000) } })).status, 400);
  assert.equal((await call(auth + '?x=1', { body: {} })).status, 400);
  await using demo = createDemoApp().listen(0, '127.0.0.1');
  await once(demo, 'listening');
  const demoCall = client(demo);
  for (const url of [auth, '/api/auth/status', '/api/auth/logout', path, '/api/max', '/api/account']) {
    for (const method of ['GET', 'POST']) assert.equal((await demoCall(url, { method })).status, 404);
  }
});

test('Удалённая привязка — раздельные браузеры, подмена, повтор и конфликт владельцев (имитация Google и MAX)', testDB, async t => {
  const { db, pool } = connectDatabase(process.env.TEST_DATABASE_URL!);
  const first = String(randomInt(1e9, 2e9));
  const other = String(randomInt(2e9, 3e9));
  const subject = crypto.randomUUID();
  const email = 'remote@example.invalid';
  const links = mailStore(db).links(config.SESSION_SECRET);
  t.after(async () => {
    await db.delete(users).where(eq(users.maxId, first));
    await links.unlink(other);
    await pool.end();
  });
  let exchanges = 0;
  let selectedSubject = subject;
  const app = createMiniApp(db, config, mini, {
    url(state) { return 'https://accounts.example.invalid/?state=' + state; },
    async exchange(code, verifier) {
      assert.equal(code, 'grant');
      assert.equal(verifier.length, 43);
      exchanges++;
      return { subject: selectedSubject, email, refresh: 'fixture' };
    },
    async revoke() { throw Error(); },
    mailbox(token) {
      assert.equal(token, 'fixture');
      return {
        async currentCursor() { return '123'; }, async profile() { throw Error(); },
        async markRead() { throw Error(); }, async metadata() { throw Error(); }, async getPlainText() { throw Error(); },
        async changes() { throw Error(); }, async list() { return { messages: [] }; },
      };
    },
  });
  await using server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const call = client(server);
  async function login(id: string) {
    const r = await call('/api/auth/max', { body: { initData: signLaunch(id) } });
    return { cookie: r.cookie, csrf: r.data.csrf as string };
  }
  const one = await login(first);
  const two = await login(other);
  const api = '/api/auth/gmail';
  const body = { action: 'start' };
  assert.equal((await call(api, { body })).status, 401);
  assert.equal((await call(api, { cookie: one.cookie, body })).status, 403);
  assert.equal((await call(api, { ...one, body: { ...body, maxId: other } })).status, 400);
  async function start(user: typeof one, action = 'start') {
    const r = await call(api, { ...user, body: { action } });
    assert.equal(r.status, 200);
    const browser = await call(r.data.path, { omitOrigin: true });
    assert.equal(browser.status, 302);
    assert.match(browser.set, /__Host-google_flow=.*HttpOnly; Secure; SameSite=Lax/);
    assert.equal((await call(r.data.path)).status, 400);
    const state = new URL(browser.headers.location).searchParams.get('state');
    const path = '/auth/google/callback?state=' + state + '&code=grant';
    const external = { cookie: browser.cookie, omitOrigin: true, headers: { 'Sec-Fetch-Site': 'cross-site' } };
    assert.equal((await call(path, one)).status, 400);
    const result = await call(path, external);
    assert.equal(result.status, 200);
    assert.equal((await call(path, external)).status, 400);
    assert.equal((await call('/api/messages', { cookie: browser.cookie })).status, 401);
    const code = result.html.match(/class="gmail-pin">(\d{8})</)?.[1];
    assert.ok(code);
    return { action: 'confirm', consent: true, code };
  }
  const confirm = await start(one);
  assert.equal((await call(api, { ...two, body: confirm })).status, 409);
  assert.equal((await call('/api/account', one)).status, 409);
  assert.equal((await call(api, { ...one, body: confirm })).status, 200);
  assert.equal((await call(api, { ...one, body: confirm })).status, 409);
  assert.equal((await call('/api/max', one)).data.email, email);
  assert.equal((await call('/api/messages', one)).status, 200);
  const conflicting = await start(two);
  assert.equal((await call(api, { ...two, body: conflicting })).status, 409);
  assert.equal((await call('/api/account', two)).status, 409);
  assert.equal((await call('/api/max', one)).data.enabled, true);
  assert.equal(exchanges, 2);
  const before = (await call('/api/max', one)).data;
  selectedSubject = crypto.randomUUID();
  const wrong = await start(one, 'upgrade');
  assert.equal((await call(api, { ...one, body: wrong })).status, 409);
  selectedSubject = subject;
  const renew = await start(one, 'upgrade');
  assert.equal((await call(api, { ...one, body: renew })).status, 200);
  assert.equal((await call('/api/max', one)).data.linkId, before.linkId);
  assert.equal((await call(api, { ...one, body: renew })).status, 409);
  const cancelled = await start(two);
  await links.unlink(other);
  assert.equal((await call(api, { ...two, body: cancelled })).status, 409);
  const expired = await start(two);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(600001);
  assert.equal((await call(api, { ...two, body: expired })).status, 409);
  assert.equal((await call('/api/account', two)).status, 409);
});

test('Google OAuth — публичный redirect URI и PKCE без сетевых запросов', async () => {
  const { googleAccess } = await import('../src/auth/oauth.js');
  const uri = origin + '/auth/google/callback';
  const url = new URL(googleAccess(config, uri).url('state', 'verifier'));
  assert.equal(url.searchParams.get('redirect_uri'), uri);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(new URL(googleAccess(config).url('state', 'verifier')).searchParams.get('redirect_uri'),
    config.GOOGLE_REDIRECT_URI);
});
