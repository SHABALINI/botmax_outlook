import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, predictions, preferencesForMailbox, parseSender, removeGroup, select } from '../frontend/inbox.js';
import { sampleInbox } from '../frontend/sample.js';

test('Правила пользовательской конфигурации, приоритет отправителя, ручная правка и удаление категории', () => {
  const [standard, custom] = preferencesForMailbox(true).profiles;
  const mail = sampleInbox()[2]!;
  assert.equal(classify(custom!, mail).id, 'lms');
  custom!.overrides[mail.externalId] = 'dean';
  assert.equal(classify(custom!, mail).id, 'dean');
  assert.equal(classify(standard!, mail).id, 'lms');
  removeGroup(custom!, 'dean');
  assert.equal(classify(custom!, mail).id, 'lms');
  removeGroup(custom!, 'other');
  assert.equal(classify(custom!, sampleInbox()[0]!).id, 'other');
  removeGroup(standard!, 'dean');
  assert.equal(classify(standard!, sampleInbox()[0]!).id, 'dean');
  assert.deepEqual(parseSender('"Анна Соколова" <anna@example.invalid>'),
    { name: 'Анна Соколова', initials: 'АС', address: 'anna@example.invalid' });
});

test('Счётчики и выборка используют одни и те же поиск, период и непрочитанные', () => {
  const profile = preferencesForMailbox(true).profiles[0]!;
  const rows = sampleInbox();
  const result = select(rows, profile, { query: '  ВЯТГУ ', group: 'lms', period: 'week', unread: true, oldest: false });
  assert.equal(result.counts.get('all'), 1);
  assert.equal(result.counts.get('lms'), 1);
  assert.equal(result.items[0]?.mail.externalId, 'demo-3');
  const all = select(rows, profile, { query: '', group: 'all', period: 'all', unread: false, oldest: true });
  assert.equal(all.items.at(0)?.mail.externalId, rows.at(-1)?.externalId);
  assert.equal(profile.groups.reduce((total, g) => total + (all.counts.get(g.id) ?? 0), 0), rows.length);
});

test('Стандартная использует метку сервера, пользовательская наследует выбранные локальные правила', () => {
  const initial = preferencesForMailbox(false);
  const sample = sampleInbox()[2]!;
  const study = { ...initial.profiles[1]!, id: 'study', name: 'Учёба' };
  const work = { ...study, id: 'work', name: 'Работа', overrides: { [sample.externalId]: 'dean' } };
  const prefs = preferencesForMailbox(false, {
    profiles: [initial.profiles[0]!, study, work], active: 'work', stars: ['saved'], demoAlerts: false,
  });
  assert.equal(prefs.active, 'server');
  assert.deepEqual(prefs.profiles.map(p => p.name), ['Стандартная', 'Пользовательская']);
  assert.deepEqual(prefs.archivedProfiles, [study]);
  const mail = { ...sample, category: 'other' as const, automaticCategory: 'lms' as const, categorySource: 'manual' as const };
  assert.equal(classify(prefs.profiles[0]!, mail).id, 'other');
  assert.equal(classify(prefs.profiles[1]!, mail).id, 'dean');
  prefs.active = 'custom';
  const again = preferencesForMailbox(false, prefs);
  assert.deepEqual(again, prefs);
});

test('Ответ ИИ в пользовательской конфигурации уступает ручной правке', () => {
  const [standard, custom] = preferencesForMailbox(false).profiles;
  const mail = sampleInbox()[2]!;
  predictions.set(custom!, new Map([[mail.externalId, 'events']]));
  assert.equal(classify(custom!, mail).id, 'events');
  assert.equal(classify(standard!, mail).id, 'other');
  custom!.overrides[mail.externalId] = 'other';
  assert.equal(classify(custom!, mail).id, 'other');
});
