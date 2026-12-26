import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/app.js';

async function listen(check?: () => Promise<unknown>) {
  const server = createApp(check).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return { server, url: 'http://127.0.0.1:' + address.port };
}

test('EJS, ресурсы Vite и /health без настроенной базы', async () => {
  const { server, url } = await listen();
  await using resource = server;
  const home = await fetch(url);
  assert.equal(home.url, url + '/mail');
  assert.doesNotMatch(await home.text(), /data-mode="demo"/);
  const page = await fetch(url + '/demo');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /data-mode="demo"/);
  assert.match(html, /Ассистент/);
  for (const path of ['/assets/mail.js', '/assets/mail.css']) {
    assert.ok(html.includes(path));
    assert.equal((await fetch(url + path)).status, 200);
  }
  assert.match(await (await fetch(url + '/mail')).text(), /data-mode="unconfigured"/);
  const diagnostics = await (await fetch(url + '/status')).text();
  assert.match(diagnostics, /Почта ВятГУ/);
  for (const path of ['/assets/app.js', '/assets/app.css']) {
    assert.ok(diagnostics.includes(path));
    assert.equal((await fetch(url + path)).status, 200);
  }
  assert.deepEqual(await (await fetch(url + '/health')).json(), { status: 'ok', database: 'unconfigured' });
});

test('при сбое БД /health не раскрывает исключение', async () => {
  const { server, url } = await listen(async () => { throw new Error('internal'); });
  await using resource = server;
  const response = await fetch(url + '/health');
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { status: 'error', database: 'unavailable' });
});

test('PostgreSQL запрещает дубликаты и удаляет письма вместе с аккаунтом', {
  skip: !process.env.TEST_DATABASE_URL,
}, async () => {
  const { connectDatabase } = await import('../src/database/client.js');
  const { db, pool } = connectDatabase(process.env.TEST_DATABASE_URL!);
  const { users, accounts, messages } = await import('../src/database/schema.js');
  const { eq } = await import('drizzle-orm');
  const maxId = crypto.randomUUID();
  const rollback = new Error('Тест завершён');
  try {
    await assert.rejects(db.transaction(async tx => {
      const [owner] = await tx.insert(users).values({ maxId }).returning();
      assert.ok(owner);
      const [account] = await tx.insert(accounts).values({
        userId: owner.id, provider: 'test', subject: 's', email: 'test@example.invalid', encryptedRefreshToken: 'fixture',
      }).returning();
      assert.ok(account);
      const mail = { accountId: account.id, externalId: '1', sender: 'test', subject: 'test', receivedAt: new Date() };
      await tx.insert(messages).values(mail);
      const duplicates = await tx.insert(messages).values(mail).onConflictDoNothing({
        target: [messages.accountId, messages.externalId],
      }).returning();
      assert.equal(duplicates.length, 0);
      await tx.delete(accounts).where(eq(accounts.id, account.id));
      assert.deepEqual(await tx.select().from(messages).where(eq(messages.accountId, account.id)), []);
      throw rollback;
    }), error => error === rollback);
  } finally {
    await pool.end();
  }
});
