import { categories, categoryDescriptions, categoryNames, type Category } from '../../shared/types/mail.js';

export { categoryNames } from '../../shared/types/mail.js';

// * разрешает окончание последнего слова. Адреса и домены не являются списком доверенных отправителей.
export const rules = {
  dean: ['декан*', 'приказ*', 'ректорат*', 'стипенди*', 'dean', 'deanery', 'registrar', 'scholarship*'],
  education: ['лаборатор*', 'лаба', 'лабы', 'лаб', 'лекци*', 'кафедр*', 'семинар*', 'задани*', 'зачет*', 'практик*',
    'экзамен*', 'учеб*', 'преподавател*', 'lab', 'labs', 'laboratory', 'lecture*', 'assignment*', 'exam', 'exams', 'examination*',
    'homework', 'seminar*', 'professor'],
  events: ['мероприяти*', 'студсовет*', 'студенческий совет', 'фестивал*', 'хакатон*', 'конференц*',
    'event', 'events', 'student council', 'festival*', 'hackathon*', 'conference*'],
  lms: ['moodle', 'lms', 'электронный курс', 'learning management system'],
  other: [],
} as const satisfies Record<Category, readonly string[]>;

type Headers = { sender?: string; subject?: string };
export type Classify = (mail: Headers) => Category;

function normalize(value = '') {
  // В From разделителями служат в том числе @, точки домена, скобки и кавычки имени.
  return ' ' + value.normalize('NFKC').toLowerCase().replaceAll('ё', 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
}

// Стабильная сортировка оставляет равные по длине фразы в порядке общего enum.
const phrases = categories.flatMap(category => rules[category].map(rule => {
  const phrase = rule.replace(/\*$/, '');
  return { category, length: phrase.length, pattern: ' ' + phrase + (rule.endsWith('*') ? '' : ' ') };
})).sort((a, b) => b.length - a.length);

export const serverGroups = categories.map(id => ({
  id, name: categoryNames[id], description: categoryDescriptions[id], words: rules[id],
}));

export const classify: Classify = ({ sender, subject }) => {
  for (const header of [sender, subject]) {
    const text = normalize(header);
    const match = phrases.find(rule => text.includes(rule.pattern));
    if (match) return match.category;
  }
  return 'other';
};

export function categoryFields({ category, categoryOverride }: { category: Category; categoryOverride: Category | null }) {
  return {
    category: categoryOverride ?? category,
    automaticCategory: category,
    categorySource: categoryOverride === null ? 'auto' as const : 'manual' as const,
  };
}
