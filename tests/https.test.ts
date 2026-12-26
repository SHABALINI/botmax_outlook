import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import test from 'node:test';
import { prepareRequest, registeredOrigin } from '../src/https.js';

test('localhost.run — только событие регистрации с допустимым временным доменом', () => {
  const line = (subject: string, type = 'run.localhost.tunnel.registered') => JSON.stringify({ subject, type });
  const host = 'example.app.lhr.life';
  assert.equal(registeredOrigin(line(host)), 'https://' + host);
  assert.equal(registeredOrigin(line(host, 'run.localhost.tunnel.notice')), undefined);
  for (const value of [host + '.example.org', host + '/mail', 'admin.localhost.run', 'a@' + host, 'localhost']) {
    assert.equal(registeredOrigin(line(value)), undefined);
  }
  assert.equal(registeredOrigin('https://' + host), undefined);
});

test('Имитация туннеля — принимаем один HTTPS-переход, отклоняем HTTP и подставленные заголовки', async t => {
  const host = 'example.app.lhr.life';
  const server = createServer((req, res) => {
    const allowed = prepareRequest(req, host, 'synthetic') && req.headers['x-mini-proxy'] === 'synthetic' &&
      req.headers.forwarded === undefined && req.headers['x-forwarded-host'] === undefined;
    res.writeHead(allowed ? 200 : 404).end();
  });
  server.listen(0, '127.0.0.1');
  t.after(() => { server.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;
  async function send(headers: Record<string, string | string[]> = {}) {
    const req = request({ hostname: '127.0.0.1', port, headers: {
      host, 'x-forwarded-host': host, 'x-forwarded-for': '192.0.2.1', 'x-forwarded-proto': 'https',
      forwarded: 'for=192.0.2.1;proto=https', ...headers,
    } });
    req.end();
    const [res] = await once(req, 'response');
    res.resume();
    return res.statusCode;
  }
  assert.equal(await send(), 200);
  for (const headers of [
    { host: 'other.invalid' }, { 'x-forwarded-host': 'other.invalid' }, { 'x-forwarded-proto': 'http' },
    { 'x-forwarded-proto': ['https', 'http'] }, { 'x-forwarded-for': '192.0.2.1, 192.0.2.2' },
    { 'x-mini-proxy': 'synthetic' }, { forwarded: ['for=192.0.2.2', 'for=192.0.2.1'] },
  ]) assert.equal(await send(headers), 404);
});
