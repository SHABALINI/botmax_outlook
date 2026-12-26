# MAX Mini App — серверный контракт

## Границы доступа

| Режим | Доступ |
| --- | --- |
| localhost:3000 | Внешний браузер, локальный Google OAuth, /mail и полное управление связью. Главная ведёт на /mail, синтетическое демо по /demo |
| Отдельный порт 3001 | Только демонстрационные HTML и CSS. Не отправлять сюда initData |
| Выделенный HTTPS origin Mini App | Страница и API одного origin. Один из двух входов обслуживает страницу, разрешённые ресурсы и методы API. Временный туннель использует loopback 3003, постоянный обратный прокси — 3002. Авторизация только из подписанного запуска MAX |

Оба входа выключены по умолчанию. Для краткой проверки запустите `npm run https` и укажите напечатанный URL в кабинете бота. Перед остановкой удалите временный URL из MAX. [Настройка и проверка](../README.md#mini-app). GET / на выделенном домене отдаёт шаблон mail в режиме max. Доступны только mail.js, mail.css, mark.svg и два шрифта Manrope в /assets/. Примеры ниже синтетические. Код приложения не должен логировать фрагмент URL, заголовки, тела, идентификаторы, почту и ответы SDK. Отключите сбор этих данных аналитикой и отчётами об ошибках.

## Запуск и сессия

1. Подключите [официальный MAX Bridge](https://dev.max.ru/docs/webapps/bridge) из `https://st.max.ru/js/max-web-app.js` до кода приложения. При каждом запуске очистите предыдущие письма и настройки из памяти. Получите строку `window.WebApp.initData`. Не декодируйте её и не собирайте заново из `initDataUnsafe`. При отсутствии Bridge или данных покажите «Откройте приложение в MAX» и прекратите загрузку. Не используйте сохранённую сессию для определения нового пользователя.
2. Сразу один раз выполните `POST /api/auth/max` с JSON `{"initData":"<строка от Bridge>"}`. Угловые скобки обозначают подстановку. Не отправляйте дополнительных полей, параметров URL, идентификаторов, токена бота. Браузер ставит Origin. Сервер принимает точный HTTPS origin приложения. Никакого CORS.
3. Только после 200 сохраните `csrf` в памяти текущей страницы. Проверьте `GET /api/auth/status` с той же cookie. При ошибке или несовпадении CSRF очистите состояние и остановите запросы. Не делайте автоматический вход по статусу после неудачного обмена. Если клиент блокирует cookie, предложите обновить MAX или открыть приложение в поддерживаемом клиенте.
4. Загружайте почту только при `gmailConnected && !needsLogin`. Пауза уведомлений чтению не мешает. Флаг `gmailConnected` сообщает о наличии связи в БД. Её актуальность проверяется при каждом запросе. Для непривязанного пользователя аккаунт в БД не создаётся.

```js
async function start() {
  const initData = window.WebApp?.initData;
  if (!initData) throw new Error('Откройте приложение в MAX');
  const response = await fetch('/api/auth/max', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ initData })
  });
  if (!response.ok) throw new Error(String(response.status));
  const session = await response.json();
  const status = await fetch('/api/auth/status', { credentials: 'same-origin', cache: 'no-store' });
  if (!status.ok) throw new Error(String(status.status));
  const current = await status.json();
  if (!session.csrf || session.csrf !== current.csrf) throw new Error('Сессия изменилась');
  return current;
}
```

Ответы входа и статуса для связанного и нового пользователя соответственно

```json
{"authenticated":true,"gmailConnected":true,"notificationsEnabled":true,"needsLogin":false,"csrf":"<из ответа>"}
```

```json
{"authenticated":true,"gmailConnected":false,"notificationsEnabled":false,"needsLogin":false,"csrf":"<из ответа>"}
```

Сессия действует 30 минут без продления в памяти одного Express-процесса. Cookie `__Host-max_session` с Path=/, HttpOnly, Secure, SameSite=None и Partitioned позволяет проверить работу в том числе во встроенном клиенте. Фактическое принятие cookie зависит от WebView и политики браузера. Не читать её из JS. Перезапуск завершает все сессии MAX. Хранить initData и CSRF в localStorage нельзя.

[Проверка MAX](https://dev.max.ru/docs/webapps/validation) использует однократное декодирование URL-пар UTF-8, сортировку ключей без hash, соединение через LF, ключ HMAC-SHA256 от токена бота с ключом WebAppData и HMAC-SHA256 строки параметров с полученным ключом. Сравнение 32 байт выполняется через timingSafeEqual. Обязательны hash, query_id, auth_date в Unix-секундах и user с числовым id. Сервер читает исходный положительный int64 как строку без округления. В существующем боте команда /connect принимает только положительные безопасные целые JS. Большие значения на стороне SDK требуют отдельной поддержки.

Bridge рекомендует час. Для первого обмена здесь выбраны 5 минут с допуском до 30 секунд вперёд. Синхронизируйте часы. Лимит 8 КиБ на строку, 32 поля, 12 КиБ на JSON. Повторные ключи запрещены. PostgreSQL хранит только отпечаток подписи и срок, просроченные записи очищаются при следующих обменах с минутным запасом. Повтор с той же действующей cookie и свежими данными идемпотентен. Другой браузер, выход и перезапуск не позволяют повторно использовать уже обменянные данные. Для нового входа закройте Mini App и откройте заново из MAX.

## Почтовые методы и CSRF

Для GET используйте относительный путь и cookie текущей сессии. Клиент также передаёт X-CSRF-Token для защиты от смены сессии в другой вкладке. Несовпадение на GET даёт 401. Для POST и PATCH после входа обязательны тот же Origin и заголовок `X-CSRF-Token` со значением `csrf`. Тела запросов передавайте как JSON. Не добавляйте query к изменяющим запросам.

| Метод | Результат |
| --- | --- |
| GET /api/account | `{"email":"student@example.invalid"}` |
| GET /api/messages | До десяти INBOX, поля категорий и unread. Дальше `/api/messages?pageToken=next` с кодированием полученного nextPageToken |
| GET /api/messages/demo-1 | Метаданные и text ранее полученного письма владельца. Текст выводить через textContent |
| POST /api/messages/demo-1/read | После отображения текста отправить `{}`. Снимает только UNREAD у этого сообщения. При успехе ответ `{"externalId":"demo-1","unread":false}` |
| POST /api/messages/saved | `{"ids":["demo-1"]}` от 1 до 300 ID, до 48 КиБ. Только найденные метаданные текущего владельца |
| PATCH /api/messages/demo-1/category | `{"category":"education"}` или `{"category":null}` для сброса, до 1 КиБ |
| GET /api/max | email, enabled, linkId, needsLogin, csrf, preferencesKey. Без MAX ID. linkId обозначает версию настроек |
| POST /api/max | Только pause и resume с актуальным linkId, до 1 КиБ. Успех `{"ok":true}`. После изменения снова читать GET /api/max |
| POST /api/auth/logout | Завершает только текущую сессию, ответ `{"authenticated":false}`. Уведомления и связь сохраняются |

[Схемы писем и категории](mail-categories-api.md) общие с локальной почтой. Категория other является ручной правкой, null возвращает автоматическую. Профили интерфейса не меняют серверные правила. Пример для уже проверенной сессии

```js
async function change(session, method, path, payload) {
  const response = await fetch(path, {
    method, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrf },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}
await change(session, 'PATCH', '/api/messages/demo-1/category', { category: 'education' });
const settings = await fetch('/api/max');
if (!settings.ok) throw new Error(String(settings.status));
const { linkId, enabled } = await settings.json();
await change(session, 'POST', '/api/max', { linkId, action: enabled ? 'pause' : 'resume' });
await change(session, 'POST', '/api/auth/logout', {});
```

Ответ исправления категории

```json
{"externalId":"demo-1","category":"education","automaticCategory":"other","categorySource":"manual"}
```

Пауза отменяет ожидающую доставку. Возобновление берёт текущую позицию Gmail. Локальные действия preview, confirm и unlink через /api/max в Mini App закрыты. Отвязка доступна через /unlink в личном чате или локально в /mail. Отключение Gmail доступно только локально. Отвязка и повторная привязка, даже к тому же получателю, прекращают доступ старой сессии.

## Ошибки

Проверяйте HTTP-код прежде разбора JSON. Поле `error` может содержать безопасное пояснение. Некоторые отказы на границе API возвращают простой текст.

| HTTP | Действие |
| --- | --- |
| 400 | Проверить JSON, параметры, ID, размер и тип содержимого |
| 401 | Скрыть письма. При отказе почтового метода один раз проверить статус. Если needsLogin, нужен Google. При 401 входа или статуса заново открыть приложение из MAX |
| 403 | Проверить Origin, CSRF, разрешённые действия. Возможен запрет Google. Не повторять запись автоматически |
| 404 | Письмо не найдено, чужое или удалено. Возможен запрещённый путь или Host |
| 409 | Проверить статус. Если связи нет, показать /connect. При конфликте настроек перечитать GET /api/max |
| 429 | Подождать, учесть Retry-After. Вход ограничен 20 попытками за минуту с адреса клиента в одном процессе. Возможен также лимит Google |
| 503 | Временная недоступность. Предложить повтор позже |

## Подключение Gmail и повторный вход Google

При HTTP 409 из-за старого разрешения Gmail отправьте `{"action":"upgrade"}` в POST /api/auth/gmail с Origin и CSRF. Откройте полученный путь во внешнем браузере и подтвердите код через confirm, как при первом подключении. Допускается только тот же Google-аккаунт при неизменной привязке. Курсор и настройка уведомлений сохраняются. После подтверждения повторите POST для отметки прочтения.

Для `gmailConnected: false` или `needsLogin: true` используйте следующие маршруты. Все POST требуют текущую сессию MAX, точный Origin и X-CSRF-Token. ID пользователя определяется только по подписанному запуску.

1. POST /api/auth/gmail с `{"action":"prepare"}` возвращает одноразовый относительный path либо `{"pending":true}`, если код уже выдан. Для нового запроса отправьте `{"action":"start"}`. На весь процесс есть 10 минут. Новый запрос заменяет предыдущий.
2. По нажатию кнопки вызовите [WebApp.openLink](https://dev.max.ru/help/miniapps) с абсолютным адресом на текущем HTTPS origin. GET /connect/google?ticket=… принимает одноразовый случайный билет и начинает [Google OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) с PKCE S256 и отдельной cookie __Host-google_flow (Secure, HttpOnly, SameSite=Lax).
3. GET /auth/google/callback проверяет state и cookie, обменивает код Google, проверяет ID token и адрес Gmail. Браузер показывает восьмизначный код. Не журналируйте URL, параметры или содержимое страниц. До подтверждения зашифрованный refresh token находится в памяти одного процесса. Внешний браузер не получает доступ к почтовому API.
4. В Mini App отправьте POST /api/auth/gmail с `{"action":"confirm","code":"12345678","consent":true}`. Пять неверных попыток отменяют код. При успехе `{"ok":true}` можно сразу запросить /api/auth/status и почту. Сервер включает уведомления с текущей позиции Gmail. Доступ обновляется только у подтвердившей сессии. Для повторного входа используйте прежний ящик. Для смены сначала выполните /unlink в личном чате. После перезапуска процесса начните вход заново.

## Чек-лист проверки подключённого клиента

1. Подготовить отдельную точку входа Mini App для HTTPS. Не использовать демоданные как резерв при сбое авторизации. Не менять локальный сценарий /mail.
2. Подключить Bridge, сделать однократный обмен на запуск, сверку cookie через статус и хранение CSRF в памяти. Отменять старые запросы и очищать содержимое при выходе и смене сессии.
3. Обработать отсутствие связи, повторный вход, ошибки и блокировку cookie. Оставить действия Google за пределами WebView.
4. Подключить список, пагинацию, детали, saved, категории и сброс. Использовать preferencesKey для изоляции локальных настроек. Не сохранять письма.
5. Добавить паузу, возобновление с обновлением linkId и выход. Проверить вход с телефона и возврат из браузера. Проверить на тестовой почте вместе с владельцем бота.
