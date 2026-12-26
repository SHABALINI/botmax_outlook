import { sortWithDeepSeek } from '../src/services/proxyapi.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { categoryFields, classify, serverGroups } from '../src/services/classification.js';

test('Категории по имени, адресу, домену и теме, включая отсутствующие заголовки', () => {
  assert.equal(classify({ sender: '"ДЕКАНАТ" <info@example.invalid>' }), 'dean');
  assert.equal(classify({ sender: 'Labs+news@example.invalid' }), 'education');
  assert.equal(classify({ sender: 'mail@events.example.invalid' }), 'events');
  assert.equal(classify({ subject: '  ЭЛЕКТРОННЫЙ   \t КУРС ' }), 'lms');
  assert.equal(classify({ subject: 'Перенос защиты лабораторной работы' }), 'education');
  for (const subject of ['зачёт', 'ЗАЧЕТ', 'Assignment due']) assert.equal(classify({ subject }), 'education');
  assert.equal(classify({ subject: 'Hackathon' }), 'events');
  assert.equal(classify({ subject: 'Приказ ректора' }), 'dean');
  assert.equal(classify({ sender: 'films@example.invalid', subject: '(Без темы)' }), 'other');
  assert.equal(classify({ sender: '', subject: '  ' }), 'other');
  assert.equal(classify({}), 'other');
});

test('Отправитель важнее темы, длинная фраза важнее короткой, равенство решает порядок enum', () => {
  assert.equal(classify({ sender: 'noreply@LMS.example.invalid', subject: 'Защита лабораторной' }), 'lms');
  assert.equal(classify({ sender: 'Moodle <dean@example.invalid>', subject: 'Приказ' }), 'lms');
  assert.equal(classify({ subject: 'Декан и студенческий совет' }), 'events');
  assert.equal(classify({ subject: 'labs dean' }), 'dean');
  assert.equal(classify({ subject: 'dean labs' }), 'dean');
});

test('Ручной выбор, включая other и совпадение с автоматическим, отличим от сброса', () => {
  for (const categoryOverride of ['other', 'lms', null] as const) {
    assert.deepEqual(categoryFields({ category: 'lms', categoryOverride }), {
      category: categoryOverride ?? 'lms', automaticCategory: 'lms', categorySource: categoryOverride ? 'manual' : 'auto',
    });
  }
});

test('ProxyAPI (имитация) — отправляются только категории и заголовки, ответ проверяется', async () => {
  const items = [{ sender: 'Анна', subject: 'Олимпиада', text: 'Секрет', externalId: 'private' }];
  const answer = (content: string) => Response.json({ choices: [{ message: { content } }] });
  let payload = '';
  const sorted = await sortWithDeepSeek(serverGroups, items, { key: 'fixture', send: async (url, init) => {
    assert.equal(url, 'https://api.proxyapi.ru/v1/chat/completions');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fixture');
    payload = String(init?.body);
    return answer('[2]');
  } });
  assert.deepEqual(sorted, ['events']);
  const body = JSON.parse(payload);
  assert.equal(body.model, 'deepseek/deepseek-v4.1-flash-1214');
  const data = JSON.parse(body.messages[1].content);
  assert.deepEqual(data.emails, [{ sender: 'Анна', subject: 'Олимпиада' }]);
  assert.equal(data.categories[2].description, serverGroups[2]!.description);
  assert.deepEqual(data.categories[2].keywords, serverGroups[2]!.words);
  for (const content of ['[5]', '[]', '[0,1]', 'bad']) {
    assert.deepEqual(await sortWithDeepSeek(serverGroups, items, { key: 'fixture', send: async () => answer(content) }), []);
  }
  assert.deepEqual(await sortWithDeepSeek(serverGroups, items, { key: 'fixture', send: async () => new Response(null, { status: 429 }) }), []);
});

test('ProxyAPI использует настройки окружения и не отправляет ключ на другой домен', async t => {
  for (const key of ['PROXYAPI_BASE_URL', 'PROXYAPI_MODEL']) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  process.env.PROXYAPI_BASE_URL = 'https://api.proxyapi.ru/test/v1/';
  process.env.PROXYAPI_MODEL = 'deepseek/test-model';
  const calls: string[] = [];
  const sort = () => sortWithDeepSeek(serverGroups, [{ sender: 'Тест', subject: 'Тест' }], {
    key: 'fixture',
    send: async (url, init) => {
      calls.push(String(url), JSON.parse(String(init?.body)).model);
      return Response.json({ choices: [{ message: { content: '[1]' } }] });
    },
  });
  assert.deepEqual(await sort(), ['education']);
  process.env.PROXYAPI_BASE_URL = 'https://api.proxyapi.ru.example.invalid/v1';
  assert.deepEqual(await sort(), []);
  assert.deepEqual(calls, ['https://api.proxyapi.ru/test/v1/chat/completions', 'deepseek/test-model']);
});
