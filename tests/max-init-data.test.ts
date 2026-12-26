import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyMaxInitData } from '../src/auth/max-init-data.js';
import { fakeBotToken, signLaunch } from './max-fixture.js';

const verify = (data: unknown) => verifyMaxInitData(data, fakeBotToken);
test('Имитация Bridge — одно декодирование, int64 без округления, единый отпечаток', () => {
  const id = '9223372036854775807';
  const raw = signLaunch(id, { start_param: 'a &=+%', chat: '{"type":"DIALOG"}' });
  const result = verify(raw);
  assert.ok(result && result.maxId === id);
  assert.ok(verify(raw.split('&').reverse().join('&').replaceAll('+', '%20'))?.fingerprint === result.fingerprint);
  for (const bad of ['9223372036854775808', '0', '-1', '1.1', '1e3', '"1"', 'null', 'true']) {
    assert.ok(!verify(signLaunch(bad)));
  }
});
test('Имитация Bridge — подмена, дубли, повреждение, отсутствующие поля и лимиты', () => {
  const raw = signLaunch('123', { start_param: 'abc' });
  assert.ok(!verifyMaxInitData(raw, 'wrong'));
  for (const value of [raw.replace('123', '124'), raw.replace('abc', 'xyz'), raw + '&query_id=x',
    raw + '&%75ser=x', raw + '&hash=x', raw.slice(0, -1), raw.split('&hash=')[0],
    raw.replace(/hash=./, 'hash=g'), raw + '&x=%zz', null, {}, signLaunch('1', { user: '{' }),
    signLaunch('1', { user: '{}' }), signLaunch('1', { start_param: 'a\nx=y' }),
    signLaunch('1', { start_param: 'a'.repeat(8192) }), signLaunch('1', { auth_date: 'bad' })]) {
    assert.ok(!verify(value));
  }
  for (const name of ['user', 'query_id', 'auth_date']) assert.ok(!verify(signLaunch('1', { [name]: undefined })));
});
test('Имитация Bridge — границы свежести и отклонения часов в секундах', () => {
  const now = 1800000000;
  for (const delta of [-300, -299, 0, 30, 31]) {
    const raw = signLaunch('1', { auth_date: String(now + delta) });
    assert.equal(!!verifyMaxInitData(raw, fakeBotToken, now * 1000), delta > -300 && delta <= 30);
  }
});
