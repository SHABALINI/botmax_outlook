import type { MailError } from '../shared/types/mail.js';
import { openOutside, bridge, byId, confirmAction, modal, showDialog, toast } from './ui.js';

export type Settings = { aiEnabled: boolean; aiAvailable: boolean; email: string; csrf: string; preferencesKey: string; maxId?: string | null;
  linkId: string | null; enabled: boolean; needsLogin: boolean };
export class RequestError extends Error {
  constructor(readonly code: number, message: string) { super(message); }
}

export const mini = document.body.dataset.mode === 'max';
const session = new AbortController();
let sessionCsrf: string | undefined;

export function endSession() {
  sessionCsrf = undefined;
  session.abort();
}

export async function request<T>(path: string, csrf?: string, body?: object, signal?: AbortSignal,
  method = csrf || body ? 'POST' : 'GET'): Promise<T> {
  const token = csrf ?? sessionCsrf;
  const response = await fetch(path, {
    method, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.any([session.signal, AbortSignal.timeout(45000), ...(signal ? [signal] : [])]),
    headers: {
      ...(token && { 'X-CSRF-Token': token }),
      ...(body && { 'Content-Type': 'application/json' }),
      ...(path === '/auth/google/disconnect' && { 'X-Mail-Action': 'disconnect' }),
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const data: MailError | null = await response.json().catch(() => null);
    throw new RequestError(response.status, data?.error || 'Не удалось выполнить запрос. Обновите страницу.');
  }
  const data = await response.json();
  session.signal.throwIfAborted();
  if (path === '/api/max' && method === 'GET' && !mini) sessionCsrf ??= data.csrf;
  return data;
}

type MaxStatus = { authenticated: boolean; csrf: string; gmailConnected: boolean; needsLogin: boolean };

export async function checkMax() {
  const state = await request<MaxStatus>('/api/auth/status');
  if (!state.authenticated || !sessionCsrf || state.csrf !== sessionCsrf) {
    throw new RequestError(401, 'Сессия изменилась. Заново откройте приложение в MAX.');
  }
  return state;
}

async function prepareLogin(csrf: string, needsLogin: boolean, connected: () => void, retry = false) {
  const api = '/api/auth/gmail';
  const guest = byId('guest');
  const form = byId<HTMLFormElement>('gmail-confirm');
  const pin = byId<HTMLInputElement>('gmail-code');
  const notice = byId('guest-notice');
  const login = byId('login');
  const { path } = await request<{ path?: string }>(api, csrf, { action: retry ? 'start' : 'prepare' });
  guest.hidden = false;
  login.hidden = !path;
  form.hidden = !!path;
  pin.value = '';
  const instruction = 'Введите восемь цифр со страницы, открывшейся после входа в Google.';
  notice.textContent = path ? (needsLogin ? 'Доступ истёк. Войдите снова в тот же Gmail.' :
    'Войдите в Google во внешнем браузере и вернитесь сюда с кодом.') : instruction;
  login.onclick = () => {
    if (!path) return;
    openOutside(path);
    notice.textContent = instruction;
    login.hidden = true;
    form.hidden = false;
  };
  byId('gmail-retry').onclick = () => {
    void prepareLogin(csrf, needsLogin, connected, true).catch(error => { notice.textContent = message(error); });
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const submit = form.querySelector('button')!;
    submit.disabled = true;
    try {
      await request(api, csrf, { action: 'confirm', code: pin.value, consent: true });
      guest.hidden = true;
      pin.value = '';
      connected();
    } catch (error) {
      notice.textContent = message(error);
      submit.disabled = false;
    }
  };
}

export async function startMax(connected: () => void) {
  const initData = bridge()?.initData;
  if (!initData) throw new RequestError(401, 'Откройте приложение из чата с ботом в MAX.');
  if (!sessionCsrf) {
    const state = await request<MaxStatus>('/api/auth/max', undefined, { initData });
    if (!state.authenticated || !state.csrf) throw new RequestError(401, 'Не удалось войти через MAX.');
    sessionCsrf = state.csrf;
  }
  const state = await checkMax();
  if (state.gmailConnected && !state.needsLogin) return true;
  await prepareLogin(state.csrf, state.needsLogin, connected);
  return false;
}

export function message(error: unknown) {
  return error instanceof RequestError ? error.message : 'Нет ответа. Проверьте соединение и повторите попытку.';
}

export function accountControls(options: {
  account: () => Settings | undefined;
  reload: () => Promise<void>;
  alerts: () => boolean;
  toggleDemo: () => void;
  logout: (message: string, clear?: boolean) => void;
}) {
  const code = byId<HTMLInputElement>('max-code');
  const toggle = byId('max-toggle');
  const entry = byId<HTMLFormElement>('max-entry');
  const accept = byId('max-accept');
  const state = byId('max-state');
  let busy = false;

  async function change(task: () => Promise<void>) {
    if (busy) return;
    busy = true;
    const error = byId('modal-error');
    error.hidden = true;
    modal.querySelectorAll('button').forEach(b => b.disabled = true);
    modal.oncancel = event => event.preventDefault();
    try {
      await task();
    } catch (e) {
      if (e instanceof RequestError && e.code === 401) return options.logout(e.message);
      if (modal.open) {
        error.textContent = message(e);
        error.hidden = false;
      } else toast(message(e));
    } finally {
      busy = false;
      modal.oncancel = null;
      modal.querySelectorAll('button').forEach(b => b.disabled = false);
    }
  }

  function render() {
    const account = options.account();
    showDialog('Уведомления в MAX', 'max');
    entry.hidden = mini || !account || !!account.linkId;
    byId('max-actions').hidden = !!account && !account.linkId;
    byId('max-confirm').hidden = true;
    byId('max-unlink').hidden = mini || !account;
    toggle.setAttribute('aria-checked', String(options.alerts()));
    code.value = '';
    if (!account) {
      state.textContent = 'Демо с тестовыми письмами. Переключатель сохраняет выбор на этом устройстве. Сообщения в MAX не отправляются.';
    } else if (!account.linkId) {
      state.textContent = account.email;
    } else {
      state.textContent = account.email + (mini ? '. ' : ' · ID MAX ' + account.maxId + '. ') +
        (account.needsLogin ? 'Войдите в Gmail повторно.' : account.enabled ? 'Уведомления включены.' :
          'На паузе. Пропущенные письма отправляться не будут.');
    }
  }

  const post = <T>(body: object) => request<T>('/api/max', options.account()!.csrf, body);
  entry.onsubmit = event => {
    event.preventDefault();
    void change(async () => {
      const { ticket, maxId } = await post<{ maxId: string; ticket: string }>({ action: 'preview', code: code.value });
      code.value = '';
      entry.hidden = true;
      byId('max-confirm').hidden = false;
      state.textContent = options.account()!.email + ' → ID MAX ' + maxId;
      accept.onclick = () => change(async () => {
        await post({ action: 'confirm', ticket, consent: true });
        await options.reload();
        modal.close();
        toast('Уведомления включены');
      });
    });
  };
  modal.addEventListener('close', () => { code.value = ''; accept.onclick = null; });
  byId('max-cancel').onclick = () => modal.close();

  function update(action: 'pause' | 'resume' | 'unlink') {
    const account = options.account()!;
    showDialog('Уведомления в MAX', 'max');
    byId('max-confirm').hidden = byId('max-actions').hidden = entry.hidden = true;
    state.textContent = 'Сохраняем…';
    void change(async () => {
      await post({ action, linkId: account.linkId });
      await options.reload();
      modal.close();
      toast({ pause: 'Уведомления на паузе', resume: 'Уведомления включены', unlink: 'MAX отвязан' }[action]);
    });
  }

  toggle.onclick = () => {
    const account = options.account();
    if (!account) {
      options.toggleDemo();
      toggle.setAttribute('aria-checked', String(options.alerts()));
    } else if (account.enabled) update('pause');
    else confirmAction('Включить уведомления?', 'Отправлять тему, отправителя, категорию и время новых писем ' +
      (mini ? 'в личный чат с ботом?' : 'на ID MAX ' + account.maxId + '?'), 'Включить', () => update('resume'));
  };
  byId('max-unlink').onclick = () => confirmAction('Отвязать MAX?',
    'Очередь уведомлений будет удалена. Подключение Gmail сохранится.', 'Отвязать', () => update('unlink'), true);

  byId('bell').onclick = byId('alerts').onclick = () => {
    if (options.account()) void change(async () => { await options.reload(); render(); });
    else render();
  };
  if (mini) {
    byId('sign-out').onclick = () => confirmAction('Выйти из приложения?',
      'Почта останется подключена. Настройки уведомлений сохранятся.', 'Выйти', () => change(async () => {
        await request('/api/auth/logout', options.account()!.csrf, {});
        options.logout('Вы вышли. Для входа заново откройте приложение из MAX.');
      }));
    return;
  }
  byId('disconnect').onclick = () => confirmAction('Отключить почту?',
    'Удалим локальные данные почты, отвяжем MAX и запросим отзыв доступа у Google. Письма в Gmail останутся.',
    'Отключить почту', () => change(async () => {
      const result = await request<{ revoked: boolean }>('/auth/google/disconnect', options.account()!.csrf);
      options.logout(result.revoked ? 'Почта отключена.' :
        'Локальные данные удалены. Проверьте доступ приложения в аккаунте Google.', true);
    }), true);
}
