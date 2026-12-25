import assert from 'node:assert/strict';
import test from 'node:test';
import { categoryFields, classify } from '../src/services/classification.js';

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
