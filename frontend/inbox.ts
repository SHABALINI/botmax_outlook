import { categoryDescriptions, categoryNames, type MailMetadata } from '../shared/types/mail.js';

export const colors = { blue: 'Голубой', green: 'Зелёный', orange: 'Оранжевый', purple: 'Фиолетовый',
  pink: 'Розовый', gray: 'Серый' };
export type Color = keyof typeof colors;
export type Group = { id: string; name: string; description: string; words: string[]; color: Color };
export type Profile = { id: string; name: string; groups: Group[]; overrides: Record<string, string> };
export type Preferences = {
  profiles: Profile[];
  active: string;
  stars: string[];
  demoAlerts: boolean;
  archivedProfiles?: Profile[];
};
export type Period = 'all' | 'today' | 'week' | 'month';

function group(id: string, name: string, color: Color, description: string, words = ''): Group {
  return { id, name, color, description, words: words ? words.split(', ') : [] };
}

function defaultGroups() {
  return [
    group('dean', 'Деканат', 'blue', 'Приказы и официальные письма', 'декан, приказ, стипенди, ректорат, dean@'),
    group('education', 'Учёба', 'green', 'Лекции, лабораторные и задания', 'лаборатор, лекци, кафедр, семинар, задание, зачёт, практик, экзамен, labs@'),
    group('events', 'Мероприятия', 'orange', 'Студенческие события и встречи', 'мероприяти, студсовет, студенческий совет, фестивал, хакатон, конференц'),
    group('lms', 'LMS', 'purple', 'Уведомления учебной платформы', 'moodle, lms, электронный курс'),
    group('other', 'Прочее', 'pink', 'Письма, которые не подошли к другим категориям'),
  ];
}

export function preferencesForMailbox(demo: boolean, saved?: Preferences): Preferences {
  // В демо нет серверных меток, поэтому используем фиксированные учебные правила.
  const groups = demo ? defaultGroups() : defaultGroups().map(item => ({
    ...item, words: [], description: categoryDescriptions[item.id as keyof typeof categoryDescriptions],
    name: categoryNames[item.id as keyof typeof categoryNames],
  }));
  const local = saved?.profiles.filter(p => p.id !== 'server') ?? [];
  const custom = local.find(p => p.id === 'custom') ?? local.find(p => p.id === saved?.active) ?? local[0];
  const prefs: Preferences = {
    active: saved?.active === 'custom' ? 'custom' : 'server',
    stars: saved?.stars ?? (demo ? ['demo-1', 'demo-5'] : []),
    demoAlerts: saved?.demoAlerts ?? true,
    profiles: [
      { id: 'server', name: 'Стандартная', groups, overrides: {} },
      { id: 'custom', name: 'Пользовательская', groups: custom?.groups ?? defaultGroups(), overrides: custom?.overrides ?? {} },
    ],
  };
  // Сохраняем остальные прежние правила при перезаписи localStorage.
  const archived = saved?.archivedProfiles ?? local.filter(p => p !== custom);
  if (archived.length) prefs.archivedProfiles = archived;
  return prefs;
}

export function preferences(key: string, demo: boolean): Preferences {
  if (!key) return preferencesForMailbox(demo);
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Preferences | null;
    if (saved && saved.profiles.some(p => p.id === saved.active) && saved.profiles.every(p =>
      p.groups.some(g => g.id === 'other') && p.groups.every(g => Object.hasOwn(colors, g.color)
        && typeof g.name === 'string' && Array.isArray(g.words) && g.words.every(w => typeof w === 'string'))
      && p.overrides && typeof p.overrides === 'object') && Array.isArray(saved.stars)) return preferencesForMailbox(demo, saved);
  } catch { /* Хранилище может быть отключено в WebView. */ }
  return preferencesForMailbox(demo);
}

export const normalize = (text: string) => text.trim().toLowerCase().replaceAll('ё', 'е');

// Ответы для пользовательской конфигурации живут только до закрытия страницы.
export const predictions = new WeakMap<Profile, Map<string, string>>();

export function classify(profile: Profile, mail: MailMetadata) {
  if (profile.id === 'server' && mail.category) {
    return profile.groups.find(g => g.id === mail.category) ?? profile.groups.find(g => g.id === 'other')!;
  }
  const override = profile.overrides[mail.externalId];
  const manual = profile.groups.find(g => g.id === override);
  if (manual) return manual;
  const predicted = predictions.get(profile)?.get(mail.externalId);
  const automatic = profile.groups.find(g => g.id === predicted);
  if (automatic) return automatic;
  const sender = normalize(mail.sender);
  const subject = normalize(mail.subject);
  // Сначала отправитель, затем тема. При совпадении приоритет у более точной фразы.
  for (const field of [sender, subject]) {
    let match: Group | undefined;
    let length = 0;
    for (const item of profile.groups) {
      for (const word of item.words) {
        if (word.length > length && field.includes(normalize(word))) {
          match = item;
          length = word.length;
        }
      }
    }
    if (match) return match;
  }
  return profile.groups.find(g => g.id === 'other')!;
}

export function removeGroup(profile: Profile, id: string) {
  if (profile.id !== 'custom' || id === 'other') return;
  profile.groups = profile.groups.filter(g => g.id !== id);
  for (const [key, value] of Object.entries(profile.overrides)) {
    if (value === id) delete profile.overrides[key];
  }
}

export function parseSender(sender: string) {
  const match = sender.match(/^([^<>]*)<([^<>]+)>$/);
  const name = match?.[1]?.trim().replace(/^"(.*)"$/, '$1') || match?.[2] || sender;
  const initials = name.split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join('').toUpperCase();
  return { name, address: match?.[2] === name ? '' : match?.[2] ?? '', initials };
}

export function dayStart(period: Period, now = new Date()) {
  if (period === 'all') return -Infinity;
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.setDate(day.getDate() - ({ today: 0, week: 6, month: 29 }[period]));
}

export type Filter = { query: string; group: string; period: Period; unread: boolean; oldest: boolean };
export function select(rows: MailMetadata[], profile: Profile, filter: Filter) {
  const query = normalize(filter.query);
  const start = dayStart(filter.period);
  const matching = rows.filter(mail => (!filter.unread || mail.unread) && Date.parse(mail.receivedAt) >= start &&
    (!query || normalize(mail.sender + ' ' + mail.subject).includes(query)))
    .map(mail => ({ mail, category: classify(profile, mail) }));
  const counts = new Map([['all', matching.length]]);
  for (const { category } of matching) counts.set(category.id, (counts.get(category.id) ?? 0) + 1);
  const items = matching.filter(item => filter.group === 'all' || item.category.id === filter.group)
    .sort((a, b) => (Date.parse(b.mail.receivedAt) - Date.parse(a.mail.receivedAt)) * (filter.oldest ? -1 : 1));
  return { items, counts };
}
