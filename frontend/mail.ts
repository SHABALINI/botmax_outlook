import './mail.css';
import type { MailCategory, MailDetail, MailMetadata, MailPage } from '../shared/types/mail.js';
import { accountControls, checkMax, endSession, mini, startMax, message, request, RequestError, type Settings } from './account.js';
import { predictions, classify, dayStart, parseSender, preferences, select, withServerProfile, type Filter, type Group, type Period, type Preferences } from './inbox.js';
import { chooseProfile, renderRules } from './profiles.js';
import { bridge, byId, choices, confirmAction, copy, el, icon, modal, navigation, openOutside, showDialog, toast } from './ui.js';

const mode = document.body.dataset.mode;
const demo = mode === 'demo';
const search = byId<HTMLInputElement>('search');
const defaults = (): Filter => ({ query: '', group: 'all', unread: false, oldest: false, period: 'all' });
const list = byId('list');
const status = byId('status');
const error = byId('error');
const star = byId('reader-star');
type Tab = 'home' | 'stars' | 'settings';
let tab: Tab = 'home';
let filter = defaults();
let account: Settings | undefined;
let prefs: Preferences;
let key = '';
let rows: MailMetadata[] = [];
let saved: MailMetadata[] = [];
let cursor: string | undefined;
let reading: MailMetadata | undefined;
let detailRequest: AbortController | undefined;
let busy = false;
let ended = false;
const profile = () => prefs.profiles.find(p => p.id === prefs.active)!;
const alerts = () => demo ? prefs.demoAlerts : !!account?.enabled;
const syncBack = navigation(back, () => !!reading || tab !== 'home');

function persist() {
  if (!key) return;
  try { localStorage.setItem(key, JSON.stringify(prefs)); }
  catch { toast('Изменения доступны только до закрытия страницы.'); }
}

function logout(notice: string, clear = false) {
  if (ended) return;
  ended = true;
  endSession();
  detailRequest?.abort();
  modal.close();
  if (clear && key) {
    try { localStorage.removeItem(key); } catch { /* Хранилище недоступно. */ }
  }
  for (const id of ['tabs', 'account-tools', 'inbox', 'settings', 'reader', 'error']) byId(id).hidden = true;
  for (const id of ['body', 'subject', 'sender', 'address', 'email', 'max-state', 'list', 'rules', 'categories',
    'choices', 'sender-avatar', 'profile-name', 'head-profile']) byId(id).replaceChildren();
  rows = saved = [];
  account = reading = undefined;
  cursor = undefined;
  key = '';
  byId('retry').onclick = byId('change').onclick = null;
  byId('date').textContent = '';
  byId('toast').hidden = true;
  tab = 'home';
  search.value = '';
  byId('guest').hidden = false;
  byId('guest-notice').textContent = notice;
  byId('login').hidden = mode !== 'gmail';
  if (!mini) byId('login').onclick = () => openOutside('/auth/google');
  syncBack();
}

async function settings() {
  const result = await request<Settings>('/api/max');
  if (account && (account.email !== result.email || account.preferencesKey !== result.preferencesKey)) {
    throw new RequestError(401, 'Аккаунт изменился. Обновите страницу.');
  }
  account = result;
  if (prefs) renderAccount();
}

function renderAccount() {
  byId('head-profile').textContent = byId('profile-name').textContent = profile().name;
  byId('email').textContent = account?.email ?? 'Демо · Тестовые письма';
  byId('bell').classList.toggle('enabled', alerts());
  byId('bell').classList.toggle('paused', !alerts() && (demo || !!account?.linkId && !account.needsLogin));
  byId('alert-state').textContent = demo ? (alerts() ? 'Включены · Демо' : 'На паузе · Демо') :
    account?.needsLogin ? 'Требуется вход в Gmail' : !account?.linkId ? 'Подключить по коду' :
      alerts() ? 'Включены' : 'На паузе';
  byId('ai-sort').hidden = !account;
  byId('ai-state').textContent = account?.aiEnabled
    ? (account.aiAvailable ? 'DeepSeek · Включена' : 'ИИ недоступен · Согласие можно отозвать')
    : account?.aiAvailable ? 'Выключена · Какие данные получит ИИ?' : 'Выключена · Сервер не настроен';
  byId('disconnect').hidden = demo || mini;
  byId('sign-out').hidden = !mini;
  byId('connect').hidden = !demo;
  if (account && !account.preferencesKey) {
    byId('local-hint').textContent = 'В текущей версии сервера настройки и избранное действуют до перезагрузки страницы. Запустите обновлённый Express для сохранения.';
  }
}

accountControls({ account: () => account, reload: settings, alerts, logout,
  toggleDemo() { prefs.demoAlerts = !prefs.demoAlerts; persist(); renderAccount(); } });
byId('connect').onclick = event => { event.preventDefault(); openOutside('/mail'); };
if (demo) byId('about-demo').onclick = () => confirmAction('Деморежим',
  'Здесь только тестовые письма. Можно настроить категории и добавить письма в избранное. Чтобы перейти к своей почте, откройте Gmail в браузере на компьютере с сервером.',
  'Перейти к почте', () => openOutside('/mail'));

async function run(label: string, task: () => Promise<void>) {
  if (busy) return;
  busy = true;
  status.textContent = label;
  error.hidden = true;
  for (const id of ['more', 'reload']) (byId<HTMLButtonElement>(id)).disabled = true;
  try { await task(); }
  catch (e) {
    if (ended) return;
    if (e instanceof RequestError && e.code === 401) return logout(e.message);
    error.hidden = false;
    error.querySelector('p')!.textContent = message(e);
    byId('retry').onclick = () => run(label, task);
  } finally {
    busy = false;
    status.textContent = '';
    for (const id of ['more', 'reload']) (byId<HTMLButtonElement>(id)).disabled = false;
  }
}

byId('ai-sort').onclick = () => {
  if (!account) return;
  const enable = !account.aiEnabled;
  const disclosure = 'DeepSeek через ProxyAPI получит имя и адрес отправителя, тему письма, а также названия, описания и ключевые слова категорий. Текст письма и вложения не передаются.';
  if (enable && !account.aiAvailable) {
    confirmAction('Сортировка с ИИ недоступна', 'Администратору нужно проверить настройки ProxyAPI. ' + disclosure,
      'Понятно', () => {});
    return;
  }
  confirmAction(enable ? 'Включить сортировку с ИИ?' : 'Отключить сортировку с ИИ?',
    enable ? disclosure + ' Это касается новых писем и писем при загрузке списка во всех профилях этого ящика. Отключить ИИ можно в настройках.'
      : 'Новые данные больше не будут передаваться в DeepSeek через ProxyAPI. Уже назначенные серверные категории сохранятся.',
    enable ? 'Разрешить и включить' : 'Отключить', () => {
      void run('Меняем настройки…', async () => {
        try {
          const result = await request<{ aiEnabled: boolean }>('/api/ai/consent', account!.csrf, { consent: enable });
          account!.aiEnabled = result.aiEnabled;
          renderAccount();
          toast(enable ? 'Сортировка с ИИ включена' : 'Сортировка с ИИ отключена');
          if (enable) await load();
          else for (const item of prefs.profiles) predictions.delete(item);
        } catch (e) {
          if (e instanceof RequestError && e.code === 401) throw e;
          toast(message(e));
        }
      });
    });
};

async function sortProfile() {
  const current = profile();
  if (!account?.aiEnabled || !account.aiAvailable || current.id === 'server') return;
  const cache = predictions.get(current) ?? new Map<string, string>();
  predictions.set(current, cache);
  const groups = current.groups.map(({ id, name, description, words }) => ({ id, name, description, words }));
  const ids = [...new Set([...rows, ...saved].map(item => item.externalId))]
    .filter(id => !current.overrides[id] && !cache.has(id));
  try {
    for (let i = 0; i < ids.length; i += 20) {
      if (!account?.aiEnabled || current !== profile() || cache !== predictions.get(current)) return;
      const { results } = await request<{ results: { id: string; category: string }[] }>('/api/ai/sort',
        account.csrf, { groups, ids: ids.slice(i, i + 20) });
      for (const item of results) cache.set(item.id, item.category);
    }
    if (!ended && current === profile() && ids.length) render();
  } catch (e) {
    if (ended) return;
    if (e instanceof RequestError && e.code === 401) return logout(e.message);
    toast('Сортировка с ИИ недоступна. Используем правила.');
  }
}

async function load(more = false) {
  if (demo) {
    const { sampleInbox } = await import('./sample.js');
    rows = sampleInbox();
  } else {
    const query = more && cursor ? '?' + new URLSearchParams({ pageToken: cursor }) : '';
    const page = await request<MailPage>('/api/messages' + query);
    if (!more) saved = [];
    const combined = more ? [...rows, ...page.messages] : page.messages;
    rows = [...new Map(combined.map(m => [m.externalId, m])).values()];
    cursor = page.nextPageToken;
  }
  renderList();
  void sortProfile();
}

async function loadSaved() {
  const known = new Set([...rows, ...saved].map(m => m.externalId));
  const missing = prefs.stars.filter(id => !known.has(id));
  for (let i = 0; i < missing.length; i += 300) {
    const page = await request<MailPage>('/api/messages/saved', account!.csrf, { ids: missing.slice(i, i + 300) });
    saved.push(...page.messages);
  }
  renderList();
  void sortProfile();
}

function setStar(button: HTMLElement, id: string) {
  const on = prefs.stars.includes(id);
  button.setAttribute('aria-pressed', String(on));
  button.title = on ? 'Убрать из избранного' : 'В избранное';
  button.setAttribute('aria-label', button.title);
  button.onclick = () => {
    if (on) prefs.stars = prefs.stars.filter(starred => starred !== id);
    else prefs.stars.push(id);
    persist();
    if (reading) setStar(star, id);
    else if (tab === 'stars') renderList();
    else setStar(button, id);
  };
}

const clock = new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit' });
const dateFormat = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short' });
const fullDate = new Intl.DateTimeFormat('ru', { dateStyle: 'long', timeStyle: 'short' });
function dateLabel(date: Date) {
  const yesterday = new Date(dayStart('today'));
  yesterday.setDate(yesterday.getDate() - 1);
  return date.valueOf() >= dayStart('today') ? clock.format(date) :
    date >= yesterday ? 'Вчера' : dateFormat.format(date).replace('.', '');
}

function row(mail: MailMetadata, category: Group) {
  const { name, initials } = parseSender(mail.sender);
  const node = el('div', 'message' + (mail.unread ? ' unread' : ''));
  const button = el('button', 'open-message');
  button.dataset.id = mail.externalId;
  const when = new Date(mail.receivedAt);
  const time = el('time', '', dateLabel(when));
  time.dateTime = mail.receivedAt;
  time.title = fullDate.format(when);
  const avatar = el('span', 'avatar ' + category.color, initials);
  avatar.setAttribute('aria-hidden', 'true');
  const info = copy(name, mail.subject);
  if (mail.unread) info.prepend(el('span', 'sr-only', 'Непрочитанное'));
  button.append(avatar, info, el('span', 'pill ' + category.color, category.name), time);
  button.onclick = () => openReader(mail);
  const favorite = el('button', 'star icon-btn');
  favorite.append(icon('star'));
  setStar(favorite, mail.externalId);
  node.append(button, favorite);
  return node;
}

function categories(counts: Map<string, number>) {
  const all = { id: 'all', name: 'Все письма', color: 'gray' };
  const groups = [all, ...profile().groups];
  const strip = byId('categories');
  byId('manage').hidden = profile().id === 'server';
  strip.replaceChildren(...groups.map((group, index) => {
    const button = el('button', 'category ' + group.color);
    button.setAttribute('aria-pressed', String(group.id === filter.group));
    const title = el('span', '', group.name);
    title.title = group.name;
    button.append(title, el('b', '', String(counts.get(group.id) ?? 0)));
    button.onclick = () => {
      filter.group = filter.group === group.id ? 'all' : group.id;
      renderList();
      const selected = strip.querySelectorAll('button')[index];
      selected?.focus({ preventScroll: true });
      selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    return button;
  }));
}

function renderList() {
  const favorites = tab === 'stars';
  const itemsById = new Map([...saved, ...rows].map(m => [m.externalId, m]));
  const source = favorites ? prefs.stars.flatMap(id => itemsById.get(id) ?? []) : rows;
  const { items, counts } = select(source, profile(), filter);
  categories(counts);
  byId('category-section').hidden = favorites;
  byId('list-title').textContent = favorites ? 'Избранное' : filter.query.trim() ? 'Результаты поиска' :
    profile().groups.find(g => g.id === filter.group)?.name ?? 'Входящие';
  byId('sort').querySelector('span')!.textContent = filter.oldest ? 'Сначала старые' : 'Сначала новые';
  byId('sort').classList.toggle('oldest', filter.oldest);
  byId('clear').hidden = !filter.query;
  byId('reload').hidden = demo || favorites;
  byId('partial').hidden = byId('more').hidden = !cursor || favorites;
  const active = byId('active-filters');
  active.replaceChildren();
  function chip(text: string, reset: () => void) {
    const button = el('button', '', text);
    button.append(icon('close'));
    button.onclick = () => { reset(); renderList(); };
    active.append(button);
  }
  if (filter.unread) chip('Непрочитанные', () => filter.unread = false);
  if (filter.period !== 'all') chip(({ today: 'Сегодня', week: 'За 7 дней', month: 'За 30 дней' })[filter.period],
    () => filter.period = 'all');
  const empty = byId('empty');
  empty.hidden = !!items.length;
  list.hidden = !items.length;
  list.replaceChildren(...items.map(item => row(item.mail, item.category)));
  if (!items.length) {
    const filtered = filter.query || filter.unread || filter.period !== 'all' || filter.group !== 'all';
    const noStars = favorites && !source.length;
    empty.querySelector('h2')!.textContent = noStars ? 'Нет избранных писем' :
      filtered ? 'Писем не найдено' : 'Входящих пока нет';
    empty.querySelector('p')!.textContent = noStars ? 'Нажмите звёздочку возле нужного письма.' :
      filtered ? 'Измените условия поиска или выберите другую категорию.' : 'Новые письма появятся здесь.';
    byId('reset').hidden = !filtered || noStars;
  }
}

function reset() {
  search.value = '';
  filter = defaults();
  renderList();
}

function render() {
  byId('tabs').hidden = byId('account-tools').hidden = false;
  byId('settings').hidden = tab !== 'settings' || !!reading;
  byId('inbox').hidden = !!reading || tab === 'settings';
  byId('reader').hidden = !reading;
  for (const button of document.querySelectorAll<HTMLElement>('[data-tab]')) {
    if (button.dataset.tab === tab) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  renderAccount();
  if (tab === 'settings') renderRules(profile(), () => { predictions.delete(profile()); persist(); render(); void sortProfile(); });
  else if (reading) renderCategory(reading);
  else renderList();
  syncBack();
}

function renderCategory(mail: MailMetadata) {
  const group = classify(profile(), mail);
  const server = profile().id === 'server';
  const button = byId('change');
  button.className = 'pill ' + group.color;
  button.querySelector('span')!.textContent = group.name;
  button.title = 'Изменить категорию · ' + group.name;
  byId('sender-avatar').className = 'avatar ' + group.color;
  button.onclick = () => {
    showDialog('Категория письма');
    const current = profile();
    const override = server ? (mail.categorySource === 'manual' ? mail.category : undefined) : current.overrides[mail.externalId];
    if (server) choices.append(el('p', 'hint', 'Изменение сохранится для этого письма в приложении и боте.'));
    for (const item of [undefined, ...current.groups]) {
      const option = el('button', 'setting choice');
      option.append(el('strong', '', item?.name ?? 'Определять автоматически'));
      if (item?.id === override) option.append(icon('check'));
      option.onclick = async () => {
        if (server) {
          if (!account || busy) return;
          busy = true;
          const buttons = choices.querySelectorAll('button');
          buttons.forEach(b => b.disabled = true);
          try {
            const result = await request<MailCategory>('/api/messages/' + encodeURIComponent(mail.externalId) +
              '/category', account.csrf, { category: item?.id ?? null }, undefined, 'PATCH');
            applyCategory(mail, result);
            if (choices.contains(option)) modal.close();
            if (!reading) renderList();
            toast(item ? 'Категория сохранена' : 'Автоматическая категория восстановлена');
          } catch (e) {
            if (ended) return;
            if (e instanceof RequestError && e.code === 401) return logout(e.message);
            const error = byId('modal-error');
            if (modal.open && choices.contains(option)) {
              error.textContent = message(e);
              error.hidden = false;
            } else toast(message(e));
          } finally {
            busy = false;
            buttons.forEach(b => b.disabled = false);
          }
          return;
        }
        if (item) current.overrides[mail.externalId] = item.id;
        else delete current.overrides[mail.externalId];
        persist();
        modal.close();
        renderCategory(mail);
        toast('Категория обновлена');
      };
      choices.append(option);
    }
  };
}

function applyCategory(mail: MailMetadata, result: Partial<MailCategory>) {
  const { category, automaticCategory, categorySource } = result;
  if (!category || !automaticCategory || !categorySource) return;
  for (const item of [mail, ...rows, ...saved]) {
    if (item.externalId === mail.externalId) Object.assign(item, { category, automaticCategory, categorySource });
  }
  if (reading === mail) renderCategory(mail);
}

async function updateAccess(mail: MailMetadata) {
  if (!mini) return openOutside('/auth/google?reauth=1');
  const api = '/api/auth/gmail';
  try {
    const { path } = await request<{ path: string }>(api, account!.csrf, { action: 'upgrade' });
    if (reading !== mail || ended) return;
    showDialog('Обновить доступ к Gmail', 'upgrade');
    const pin = byId<HTMLInputElement>('upgrade-pin');
    const form = byId<HTMLFormElement>('upgrade');
    pin.value = '';
    byId('upgrade-open').onclick = () => openOutside(path);
    form.onsubmit = async event => {
      event.preventDefault();
      const submit = form.querySelector('button.primary') as HTMLButtonElement;
      submit.disabled = true;
      try {
        await request(api, account!.csrf, { action: 'confirm', code: pin.value, consent: true });
        pin.value = '';
        modal.close();
        if (reading === mail) void markRead(mail);
      } catch (e) {
        byId('modal-error').hidden = false;
        byId('modal-error').textContent = message(e);
      } finally { submit.disabled = false; }
    };
  } catch (e) { toast(message(e)); }
}

async function markRead(mail: MailMetadata) {
  if (!account || mail.unread === false) return;
  const notice = byId('read-status');
  notice.hidden = true;
  try {
    // После показа текста запрос должен завершиться даже при быстром возврате в список.
    await request('/api/messages/' + encodeURIComponent(mail.externalId) + '/read', account.csrf, {});
    for (const item of [mail, ...rows, ...saved]) {
      if (item.externalId === mail.externalId) item.unread = false;
    }
    if (!reading && tab !== 'settings') renderList();
  } catch (e) {
    if (ended || reading !== mail) return;
    const upgrade = e instanceof RequestError && e.code === 409;
    notice.hidden = false;
    byId('read-notice').textContent = upgrade ? 'Чтобы отмечать письма прочитанными, разрешите изменение почты в Google.'
      : 'Не удалось отметить письмо прочитанным. ' + message(e);
    const retry = byId('read-retry');
    retry.textContent = upgrade ? 'Обновить доступ к Gmail' : 'Повторить';
    retry.onclick = () => upgrade ? updateAccess(mail) : markRead(mail);
  }
}

async function loadDetail(mail: MailMetadata) {
  detailRequest?.abort();
  detailRequest = new AbortController();
  const { signal } = detailRequest;
  const body = byId('body');
  const change = byId<HTMLButtonElement>('change');
  change.disabled = true;
  body.textContent = 'Открываем письмо…';
  error.hidden = true;
  try {
    const detail = await request<MailDetail>('/api/messages/' + encodeURIComponent(mail.externalId),
      undefined, undefined, signal);
    if (signal.aborted) return;
    applyCategory(mail, detail);
    body.textContent = detail.text || 'В письме нет текста.';
    void markRead(mail);
  } catch (e) {
    if (signal.aborted) return;
    if (ended) return;
    if (e instanceof RequestError && e.code === 401) return logout(e.message);
    body.textContent = '';
    error.hidden = false;
    error.querySelector('p')!.textContent = message(e);
    byId('retry').onclick = () => loadDetail(mail);
  } finally {
    if (!signal.aborted) change.disabled = false;
  }
}

let priorScroll = 0;
function openReader(mail: MailMetadata) {
  if (busy) return;
  priorScroll = window.scrollY;
  reading = mail;
  byId('read-status').hidden = true;
  byId('read-retry').onclick = null;
  history.pushState({ reader: true }, '');
  const sender = parseSender(mail.sender);
  byId('subject').textContent = mail.subject;
  byId('sender').textContent = sender.name;
  byId('sender-avatar').textContent = sender.initials;
  byId('address').textContent = sender.address;
  byId('date').textContent = fullDate.format(new Date(mail.receivedAt));
  setStar(star, mail.externalId);
  const body = byId('body');
  body.textContent = '';
  render();
  window.scrollTo(0, 0);
  byId('subject').focus({ preventScroll: true });
  if (demo) {
    body.textContent = (mail as MailDetail).text;
    mail.unread = false;
  } else void loadDetail(mail);
}

function go(next: Tab) {
  if (reading) history.replaceState(null, '');
  detailRequest?.abort();
  reading = undefined;
  byId('body').textContent = '';
  error.hidden = true;
  if (next !== tab) {
    filter = defaults();
    search.value = '';
  }
  tab = next;
  render();
  window.scrollTo(0, 0);
  if (account?.preferencesKey && tab === 'stars') void run('Проверяем избранное…', loadSaved);
}

function back() {
  if (reading) history.back();
  else if (tab !== 'home') go('home');
}
history.scrollRestoration = 'manual';
window.addEventListener('popstate', () => {
  if (!reading) return;
  detailRequest?.abort();
  const externalId = reading.externalId;
  reading = undefined;
  modal.close();
  error.hidden = true;
  byId('body').textContent = '';
  render();
  window.scrollTo(0, priorScroll);
  const target = [...list.querySelectorAll<HTMLButtonElement>('button.open-message')]
    .find(node => node.dataset.id === externalId);
  target?.focus({ preventScroll: true });
});
byId('back').onclick = back;
for (const button of document.querySelectorAll<HTMLElement>('[data-tab]')) {
  button.onclick = () => go(button.dataset.tab as Tab);
}
byId('manage').onclick = () => {
  go('settings');
  byId('manage-title').scrollIntoView({ block: 'nearest' });
};
byId('choose-profile').onclick = byId('profile').onclick = () => chooseProfile(prefs, () => {
  filter.group = 'all';
  persist();
  render();
  void sortProfile();
}, account?.email);
search.oninput = () => { filter.query = search.value; renderList(); };
byId('clear').onclick = () => { search.value = filter.query = ''; renderList(); search.focus(); };
byId('reset').onclick = reset;
byId('sort').onclick = () => { filter.oldest = !filter.oldest; renderList(); };
byId('filters').onclick = () => {
  showDialog('Фильтры', 'filter-form');
  const form = byId<HTMLFormElement>('filter-form');
  const period = form.querySelector('select')!;
  const unread = form.querySelector('input')!;
  period.value = filter.period;
  unread.checked = filter.unread;
  unread.closest('label')!.hidden = !demo && (tab === 'stars' || !rows.some(row => row.unread !== undefined));
  form.onsubmit = event => {
    event.preventDefault();
    filter.period = period.value as Period;
    filter.unread = unread.checked;
    modal.close();
    renderList();
  };
};
byId('reload').onclick = () => run('Обновляем…', async () => { await settings(); await load(); toast('Почта обновлена'); });
byId('more').onclick = () => run('Загружаем письма…', () => load(true));
window.addEventListener('keydown', event => {
  if (modal.open || event.defaultPrevented) return;
  if (event.key === 'Escape' && event.target !== search) back();
  if (event.key === '/' && !byId('inbox').hidden && event.target !== search) {
    event.preventDefault();
    search.focus();
  }
});
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });

const errors: Record<string, string> = {
  state: 'Ссылка для входа устарела или уже использована. Начните заново.',
  denied: 'Вы отменили подключение Gmail.',
  oauth: 'Не удалось подтвердить доступ. Разрешите чтение и изменение почты Gmail и повторите вход.',
  refresh: 'Google не предоставил постоянный доступ. Повторите вход с подтверждением разрешений.',
};
const reason = new URLSearchParams(location.search).get('error');
if (reason && mode === 'gmail') history.replaceState(null, '', '/mail');
async function checkSession() {
  if (!mini || !account || ended || document.hidden) return;
  try {
    const state = await checkMax();
    if (!state.gmailConnected || state.needsLogin) logout('Откройте приложение заново для входа в Gmail.');
  }
  catch (e) {
    if (e instanceof RequestError && e.code === 401) logout(e.message);
  }
}
if (mini) {
  // Сообщаем клиенту MAX о готовности интерфейса до долгих запросов к Gmail.
  try { bridge()?.ready?.(); } catch { /* Старые клиенты могут не поддерживать WebAppReady. */ }
  document.addEventListener('visibilitychange', checkSession);
  window.setInterval(checkSession, 60000);
}
async function initialize() {
  if (mode === 'unconfigured') return logout('На этом сервере Gmail не настроен.');
  if (mini) {
    if (!await startMax(() => { void run('Загружаем почту…', initialize); })) return;
    await settings();
  } else if (!demo) {
    try { await settings(); }
    catch (e) {
      if (e instanceof RequestError && e.code === 401) return logout(
        reason && Object.hasOwn(errors, reason) ? errors[reason]! : '');
      throw e;
    }
  }
  const suffix = demo ? 'demo' : account?.preferencesKey;
  key = suffix ? 'assistant.v1.' + suffix : '';
  prefs = preferences(key, demo);
  if (!demo) prefs = withServerProfile(prefs);
  await load();
  render();
}
void run(mini ? 'Входим через MAX…' : 'Загружаем почту…', initialize);
