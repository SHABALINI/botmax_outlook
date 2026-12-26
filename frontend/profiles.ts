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
  const editable = profile.id === 'custom';
  byId('add').hidden = !editable;
  byId('local-hint').textContent = editable
    ? 'Правила и исправления сохраняются в этом браузере. При включённом ИИ настройки категорий передаются для сортировки.'
    : 'Чтобы добавлять и менять категории, выберите конфигурацию «Пользовательская».';
  byId('add').onclick = editable ? () => edit(profile, save) : null;
  byId('rules').replaceChildren(...profile.groups.map(item => {
    if (!editable) {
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
  showDialog('Выбрать конфигурацию');
  if (email) choices.append(el('strong', '', email));
  for (const p of prefs.profiles) {
    const button = el('button', 'setting choice');
    const description = p.id === 'custom'
      ? 'Можно добавлять и менять категории в этом браузере'
      : email ? 'Фиксированные категории бота' : 'Фиксированные категории';
    button.append(copy(p.name, description));
    button.setAttribute('aria-pressed', String(p.id === prefs.active));
    if (p.id === prefs.active) button.append(icon('check'));
    button.onclick = () => {
      prefs.active = p.id;
      modal.close();
      save();
    };
    choices.append(button);
  }
}
