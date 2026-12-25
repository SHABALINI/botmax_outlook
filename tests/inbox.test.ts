import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, defaults, parseSender, removeGroup, select } from '../frontend/inbox.js';
import { sampleInbox } from '../frontend/sample.js';

test('Правила профиля, приоритет отправителя, ручная правка и удаление категории', () => {
  const [study, work] = defaults().profiles;
  const mail = sampleInbox()[2]!;
  assert.equal(classify(study!, mail).id, 'lms');
  study!.overrides[mail.externalId] = 'dean';
  assert.equal(classify(study!, mail).id, 'dean');
  assert.equal(classify(work!, mail).id, 'other');
  removeGroup(study!, 'dean');
  assert.equal(classify(study!, mail).id, 'lms');
  removeGroup(study!, 'other');
  assert.equal(classify(study!, sampleInbox()[0]!).id, 'other');
  assert.deepEqual(parseSender('"Анна Соколова" <anna@example.invalid>'),
    { name: 'Анна Соколова', initials: 'АС', address: 'anna@example.invalid' });
});

test('Счётчики и выборка используют одни и те же поиск, период и непрочитанные', () => {
  const profile = defaults().profiles[0]!;
  const rows = sampleInbox();
  const result = select(rows, profile, { query: '  ВЯТГУ ', group: 'lms', period: 'week', unread: true, oldest: false });
  assert.equal(result.counts.get('all'), 1);
  assert.equal(result.counts.get('lms'), 1);
  assert.equal(result.items[0]?.mail.externalId, 'demo-3');
  const all = select(rows, profile, { query: '', group: 'all', period: 'all', unread: false, oldest: true });
  assert.equal(all.items.at(0)?.mail.externalId, rows.at(-1)?.externalId);
  assert.equal(profile.groups.reduce((total, g) => total + (all.counts.get(g.id) ?? 0), 0), rows.length);
});
