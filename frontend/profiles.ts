import { colors, normalize, removeGroup, type Color, type Group, type Preferences, type Profile } from './inbox.js';
import { byId, choices, confirmAction, copy, el, icon, modal, showDialog, toast } from './ui.js';

const editor = byId<HTMLFormElement>('editor');
const field = (name: string) => editor.elements.namedItem(name) as HTMLInputElement;
for (const [value, name] of Object.entries(colors)) {
  const label = el('label', value);
  label.title = name;
  const input = el('input');
  input.type = 'radio';
  input.value = value;
  input.name = 'color';
  input.setAttribute('aria-label', name);
  label.append(input, icon('check'));
  byId('palette').append(label);
}

function edit(profile: Profile, save: () => void, item?: Group) {
  showDialog(item ? 'Изменить категорию' : 'Новая категория', 'editor');
  const name = field('category');
  name.value = item?.name ?? '';
  name.setCustomValidity('');
  name.oninput = () => name.setCustomValidity('');
  field('description').value = item?.description ?? '';
  field('words').value = item?.words.join(', ') ?? '';
  field('color').value = item?.color ?? 'blue';
  const del = byId('delete');
  del.hidden = !item || item.id === 'other';
  del.onclick = () => {
    if (item) confirmAction('Удалить категорию?', 'Письма из категории «' + item.name +
      '» распределятся по оставшимся правилам. Сами письма сохранятся.', 'Удалить', () => {
        removeGroup(profile, item.id);
        save();
        toast('Категория удалена');
      }, true);
  };
  editor.onsubmit = event => {
    event.preventDefault();
    const value = name.value.trim();
    const duplicate = normalize(value) === 'все письма' || profile.groups.some(g =>
      g.id !== item?.id && normalize(g.name) === normalize(value));
    if (!value || duplicate) {
      name.setCustomValidity(duplicate ? 'Такая категория уже есть' : 'Укажите название');
      name.reportValidity();
      return;
    }
    const data: Group = {
      id: item?.id ?? crypto.randomUUID(), name: value, description: field('description').value.trim(),
      words: [...new Set(field('words').value.split(/[,\n]/).map(w => w.trim()).filter(Boolean))],
      color: field('color').value as Color,
    };
    if (item) Object.assign(item, data);
    else profile.groups.splice(profile.groups.length - 1, 0, data);
    modal.close();
    save();
    toast('Категория сохранена');
  };
}

export function renderRules(profile: Profile, save: () => void) {
  const server = profile.id === 'server';
  byId('add').hidden = server;
  byId('local-hint').textContent = server
    ? 'Категории общие с ботом. Откройте письмо, чтобы исправить категорию или вернуть автоматический выбор. Метки Gmail не меняются.'
    : 'Категории и исправления этого профиля действуют только на устройстве. При включённом ИИ настройки категорий передаются для сортировки.';
  byId('add').onclick = server ? null : () => edit(profile, save);
  byId('rules').replaceChildren(...profile.groups.map(item => {
    if (server) {
      const row = el('div', 'setting rule');
      row.append(copy(item.name, item.description));
      return row;
    }
    const button = el('button', 'setting rule');
    const info = copy(item.name, item.description);
    if (item.words.length) info.append(el('small', '', item.words.join(', ')));
    button.append(info, icon('edit'));
    button.onclick = () => edit(profile, save, item);
    return button;
  }));
}

export function chooseProfile(prefs: Preferences, save: () => void, email?: string) {
  showDialog('Выбрать профиль');
  if (email) choices.append(el('strong', '', email));
  choices.append(el('p', 'hint', email
    ? '«Почта MAX» использует категории бота. Другие профили меняют только отображение писем на устройстве.'
    : 'У каждого профиля свои категории и правила для одного почтового ящика.'));
  for (const [index, p] of prefs.profiles.entries()) {
    const button = el('button', 'setting choice');
    const color = p.id === 'server' ? 'orange' : p.id === 'study' ? 'blue' : p.id === 'work' ? 'green' : 'purple';
    button.append(el('span', 'badge ' + color, String(index + 1)),
      copy(p.name, 'Категорий — ' + p.groups.length));
    if (p.id === prefs.active) button.append(icon('check'));
    button.onclick = () => {
      prefs.active = p.id;
      modal.close();
      save();
    };
    choices.append(button);
  }
}
