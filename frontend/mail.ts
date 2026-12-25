import './mail.css';
import type { MailAccount, MailDetail, MailError, MailMetadata, MailPage } from '../shared/types/mail.js';

const byId = (id: string) => document.getElementById(id)!;
const list = byId('list');
const status = byId('status');
const more = byId('more');
const retry = byId('retry');
const errors: Record<string, string> = {
  state: 'Ссылка для входа устарела или уже использована. Начните заново.',
  denied: 'Вы отменили подключение Gmail.',
  oauth: 'Не удалось подтвердить доступ. Проверьте разрешение на чтение Gmail и повторите вход.',
  refresh: 'Google не предоставил постоянный доступ. Повторите вход с подтверждением разрешений.',
};
const error = new URLSearchParams(location.search).get('error');
history.replaceState(null, '', '/mail');

function guest(message: string) {
  byId('inbox').hidden = true;
  byId('guest').hidden = false;
  byId('email').textContent = '';
  list.replaceChildren();
  status.textContent = message;
}

class RequestError extends Error {
  constructor(readonly code: number, message: string) { super(message); }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) throw new RequestError(response.status, ((await response.json()) as MailError).error);
  return response.json();
}

async function run(label: string, action: () => Promise<void>) {
  retry.hidden = true;
  status.textContent = label;
  document.querySelectorAll('button').forEach(b => b.disabled = true);
  try {
    await action();
    if (status.textContent === label) status.textContent = '';
  } catch (e) {
    if (e instanceof RequestError && e.code === 401) return guest(e.message);
    status.textContent = e instanceof RequestError ? e.message : 'Нет ответа. Проверьте соединение.';
    retry.hidden = false;
    retry.onclick = () => run(label, action);
  } finally {
    document.querySelectorAll('button').forEach(b => b.disabled = false);
  }
}

function row(mail: MailMetadata) {
  const article = document.createElement('article');
  const button = document.createElement('button');
  const sender = document.createElement('strong');
  const subject = document.createElement('span');
  const time = document.createElement('time');
  const body = document.createElement('p');
  sender.textContent = mail.sender;
  subject.textContent = mail.subject;
  time.dateTime = mail.receivedAt;
  time.textContent = new Date(mail.receivedAt).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
  button.append(sender, subject, time);
  body.hidden = true;
  button.setAttribute('aria-expanded', 'false');
  button.onclick = () => run('Открываем письмо…', async () => {
    if (body.hidden) {
      const detail = await request<MailDetail>('/api/messages/' + encodeURIComponent(mail.externalId));
      body.textContent = detail.text;
    } else body.textContent = '';
    body.hidden = !body.hidden;
    button.setAttribute('aria-expanded', String(!body.hidden));
  });
  article.append(button, body);
  return article;
}

async function load(pageToken?: string) {
  const query = pageToken ? '?' + new URLSearchParams({ pageToken }) : '';
  const page = await request<MailPage>('/api/messages' + query);
  if (!pageToken) list.replaceChildren();
  list.append(...page.messages.map(row));
  if (!list.children.length) status.textContent = 'Во входящих пока нет писем.';
  more.hidden = !page.nextPageToken;
  more.onclick = () => run('Загружаем письма…', () => load(page.nextPageToken));
}

byId('reload').onclick = () => run('Обновляем…', () => load());
byId('disconnect').onclick = () => {
  if (!confirm('Удалить локальные данные почты и отозвать доступ проекта в Google?')) return;
  void run('Отключаем почту…', async () => {
    const result = await request<{ revoked: boolean }>('/auth/google/disconnect',
      { method: 'POST', headers: { 'X-Mail-Action': 'disconnect' } });
    guest(result.revoked ? 'Почта отключена.' : 'Локальные данные удалены. Проверьте доступ приложения в аккаунте Google.');
  });
};

window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
void run('Проверяем подключение…', async () => {
  let account;
  try {
    account = await request<MailAccount>('/api/account');
  } catch (e) {
    if (e instanceof RequestError && e.code === 401) return guest(error && Object.hasOwn(errors, error) ? errors[error]! : '');
    throw e;
  }
  byId('email').textContent = account.email;
  byId('inbox').hidden = false;
  status.textContent = 'Загружаем письма…';
  await load();
  if (list.children.length) status.textContent = '';
});
