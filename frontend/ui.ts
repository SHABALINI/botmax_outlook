const paths = {
  home: 'M3 10 12 2.8 21 10v9a2 2 0 0 1-2 2h-4v-7H9v7H5a2 2 0 0 1-2-2Z',
  star: 'M11.2 3a.9.9 0 0 1 1.6 0l2.58 5.22 5.77.84a.9.9 0 0 1 .5 1.54l-4.17 4.06.98 5.74a.9.9 0 0 1-1.3.95L12 18.64l-5.16 2.71a.9.9 0 0 1-1.3-.95l.98-5.74-4.17-4.06a.9.9 0 0 1 .5-1.54l5.77-.84z',
  settings: 'M9.6 3.9 10.2 2h3.6l.6 1.9 2.1.9 1.9-.9 2.6 2.6-.9 1.9.9 2.1 1.8.6v3.5l-2 .6-.8 2 .8 1.8-2.5 2.5-1.9-.9-2 .9-.6 1.7h-3.6l-.6-1.7-2.1-.9-1.9.9L3 19l.9-1.9-.9-2-1.8-.6V11l1.8-.6.9-2L3 6.5l2.6-2.6 1.9.9z M15.55 12.6a3.55 3.55 0 1 1-7.1 0 3.55 3.55 0 0 1 7.1 0',
  bell: 'M5.3 10a6.7 6.7 0 1 1 13.4 0c0 3.4.7 4.1 1.6 5.5a1.5 1.5 0 0 1-1.3 2.3H5a1.5 1.5 0 0 1-1.3-2.3c.9-1.4 1.6-2.1 1.6-5.5ZM10 21q2 1.8 4 0',
  down: 'm6 9 6 6 6-6', right: 'm9 6 6 6-6 6', back: 'M20 12H4m7-7-7 7 7 7',
  plus: 'M5 12h14M12 5v14', close: 'm6 6 12 12M6 18 18 6', check: 'M5 12l4.5 4.5L19 7',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5',
  filters: 'M3 7h10m5 0h3M3 17h3m5 0h10 M18 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M11 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0',
  edit: 'm4 16 12-12a2.8 2.8 0 0 1 4 4L8 20l-5 1z M14.5 5.5l4 4M14 21h7',
  sort: 'M8 4v16m-4-4 4 4 4-4M13 5h8m-8 5h6m-4 5h2',
  refresh: 'M20 10a8.3 8.3 0 0 0-14-4L3 9m0-5v5h5m-4 5a8.3 8.3 0 0 0 14 4l3-3m0 5v-5h-5',
  mail: 'M3 6.5A1.5 1.5 0 0 1 4.5 5h15A1.5 1.5 0 0 1 21 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5zM4 7l8 6 8-6',
  unlink: 'm8 16 8-8m-5-2 2-2a5 5 0 0 1 7 7l-2 2M6 11l-2 2a5 5 0 0 0 7 7l2-2M4 4l16 16',
  inbox: 'M3 13 5.8 5.5A2 2 0 0 1 7.7 4h8.6a2 2 0 0 1 1.9 1.5L21 13v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 13h5l1.7 3h4.6l1.7-3h5',
  dean: 'm2 7 10-5 10 5v1H2zM5 11v6m4.7-6v6m4.6-6v6m4.7-6v6M4 20h16M2 22h20',
  education: 'M1.5 9 12 4l10.5 5L12 14zM5 11v5.5c4.5 3.3 9.5 3.3 14 0V11M22 9v7',
  events: 'M5.5 5h13A2.5 2.5 0 0 1 21 7.5v11a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 18.5v-11A2.5 2.5 0 0 1 5.5 5ZM3 10h18M8 3v4m8-4v4m-9 7h.5m4 0h.5m4 0h.5M7 17.5h.5m4 0h.5',
  lms: 'M4.5 4h15A1.5 1.5 0 0 1 21 5.5v10a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 15.5v-10A1.5 1.5 0 0 1 4.5 4ZM12 17v4m-4 0h8M3 13h18',
  other: 'M5 3h3q2 0 2 2v3q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM16 3h3q2 0 2 2v3q0 2-2 2h-3q-2 0-2-2V5q0-2 2-2ZM5 14h3q2 0 2 2v3q0 2-2 2H5q-2 0-2-2v-3q0-2 2-2ZM16 14h3q2 0 2 2v3q0 2-2 2h-3q-2 0-2-2v-3q0-2 2-2Z',
  work: 'M9 7V4h6v3M3 7h18v13H3zM3 12h18m-10 0v2h2v-2',
  tag: 'M3 5v7l9 9 9-9-9-9H5a2 2 0 0 0-2 2ZM8 8h.1',
  personal: 'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21a8 6 0 1 1 16 0',
  google: 'M19 7a8.4 8.4 0 1 0 1 5h-7',
};

export const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}
export function icon(name: string) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('icon');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', Object.hasOwn(paths, name) ? paths[name as keyof typeof paths] : paths.tag);
  svg.append(path);
  return svg;
}
document.querySelectorAll<HTMLElement>('[data-icon]').forEach(i => i.replaceWith(icon(i.dataset.icon!)));

export function copy(name: string, secondary: string) {
  const node = el('span', 'copy');
  node.append(el('strong', '', name), el('span', '', secondary));
  return node;
}

export const modal = byId<HTMLDialogElement>('modal');
export const choices = byId('choices');
export const bridge = () => (window as Window & { WebApp?: {
  initData?: string;
  ready?(): void;
  BackButton?: { show(): void; hide(): void; onClick(cb: () => void): void };
  openLink(url: string): void;
} }).WebApp;
export const embedded = () => !!bridge() || window !== window.top ||
  /WebAppData=/i.test(location.hash + location.search) || /; wv\)|\bMAX\/\d/i.test(navigator.userAgent);

export function openOutside(path: string) {
  if (bridge()) bridge()!.openLink(new URL(path, location.origin).href);
  else if (embedded()) toast('Откройте страницу во внешнем браузере.');
  else location.assign(path);
}

// Проверка данных запуска выполняется сервером до загрузки почты.
export function navigation(back: () => void, nested: () => boolean) {
  function sync() {
    const button = bridge()?.BackButton;
    if (modal.open || nested()) button?.show();
    else button?.hide();
  }
  function bind() {
    bridge()?.BackButton?.onClick(() => modal.open ? modal.close() : back());
    sync();
  }
  if (document.body.dataset.mode === 'demo' && location.protocol === 'https:' &&
      !bridge() && /WebAppData=/i.test(location.hash + location.search)) {
    const sdk = document.createElement('script');
    sdk.src = 'https://st.max.ru/js/max-web-app.js';
    sdk.onload = bind;
    document.head.append(sdk);
  } else bind();
  new MutationObserver(sync).observe(modal, { attributes: true, attributeFilter: ['open'] });
  return sync;
}

export function showDialog(title: string, content = 'choices') {
  byId('modal-title').textContent = title;
  choices.replaceChildren();
  for (const id of ['choices', 'filter-form', 'editor', 'max', 'upgrade', 'confirm', 'modal-error']) byId(id).hidden = id !== content;
  if (!modal.open) modal.showModal();
  modal.scrollTop = 0;
}

export function confirmAction(title: string, text: string, label: string, action: () => void, danger = false) {
  showDialog(title, 'confirm');
  byId('confirm').querySelector('p')!.textContent = text;
  const approve = byId('approve');
  approve.textContent = label;
  approve.className = danger ? 'primary danger' : 'primary';
  approve.onclick = () => { modal.close(); action(); };
}

byId('close').onclick = byId('cancel').onclick = () => modal.close();
modal.onclick = event => {
  if (event.target !== modal) return;
  const { left, right, top, bottom } = modal.getBoundingClientRect();
  if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) modal.close();
};

let timer: number;
export function toast(message: string) {
  const node = byId('toast');
  node.textContent = message;
  node.hidden = false;
  window.clearTimeout(timer);
  timer = window.setTimeout(() => node.hidden = true, 2800);
}
