# Почта ВятГУ · запуск демо MAX после перезагрузки

Откройте [бота в MAX](https://max.ru/se1000017467_1_bot). Команда `/start` показывает приветствие, `/demo` — пример уведомления с тестовым письмом. У демо нет доступа к Gmail. [Локальная проверка Gmail](#gmail) запускается отдельно.

## Запуск с кнопкой «Открыть тестовое письмо»

На этом компьютере зависимости, сертификат и токен уже настроены. Нужны интернет и три вкладки терминала. Оставьте их открытыми до конца показа. Для демо запускать PostgreSQL, Docker и `npm run dev` не требуется.

### 1. Первая вкладка — страница письма

```bash
cd /home/makar/botMax-outlook
npm run demo
```

Откройте [локальную страницу](http://127.0.0.1:3001/). Должно появиться письмо «Перенос защиты лабораторной № 4».

### 2. Вторая вкладка — публичная ссылка

```bash
cd /home/makar/botMax-outlook
npm run tunnel
```

Найдите строку с **tunneled with tls termination**. Скопируйте только адрес от `https://` до конца этой строки. Ссылки на документацию выше пропустите. Проверьте в браузере, что по адресу открывается то же письмо.

### 3. Третья вкладка — адрес кнопки и бот

```bash
cd /home/makar/botMax-outlook
nano .env
```

Найдите строку `PUBLIC_BASE_URL=` и замените старый адрес после знака равенства на скопированный HTTPS-адрес. Не меняйте MAX_BOT_TOKEN. Сохраните через Ctrl+O, Enter и выйдите через Ctrl+X.

```bash
npm run bot
```

Дождитесь сообщения `MAX: запуск Long Polling, /start и /demo se1000017467_1_bot`. После успешного запроса появится `MAX: первый успешный ответ Long Polling`.

### 4. Проверка с телефона

Отправьте боту `/start`, затем `/demo`. Нажмите кнопку **в новом сообщении**. Должна открыться страница письма. В третьей вкладке при отправке ответа появится `MAX: ответ принят сервером`.

## Если что-то пошло не так

- **Бот работает, но ссылка устарела или вторая вкладка пишет Timeout.** Остановите бота в третьей вкладке через Ctrl+C. Если туннель ещё работает, остановите его во второй вкладке. Повторите шаги 2–4. При смене адреса кнопки в старых сообщениях не обновляются.
- **Нужен быстрый показ без кнопки.** Остановите предыдущий экземпляр бота. В одной вкладке выполните команды ниже. Письмо целиком придёт в чат. Значение в .env сохранится.
  
  ```bash
  cd /home/makar/botMax-outlook
  PUBLIC_BASE_URL='' npm run bot
  ```
- **Порт 3001 занят.** Проверьте локальную страницу из шага 1. Если это демо, переходите к шагу 2. Не открывайте туннель к неизвестному приложению.
- **Бот молчит.** Проверьте интернет, имя бота в терминале, наличие .env и data/max-root.crt. Должен работать один экземпляр Long Polling. Если обнаружен webhook, бот сохранит подписку и завершится.
- **Остановка после показа.** Нажмите Ctrl+C в каждой вкладке в обратном порядке. Не закрывайте ноутбук во время показа. Для следующего запуска получите свежую ссылку.

Публичный порт 3001 отдаёт только тестовое письмо и CSS. Не используйте временный туннель для OAuth и реальной почты. Не публикуйте .env.

<a id="gmail"></a>

## Gmail на этом компьютере

В обычном браузере откройте [локальные входящие](http://localhost:3000/mail). Используйте именно localhost, вне MAX и других WebView. Если сервер и PostgreSQL уже работают, повторно запускать их не нужно. После перезагрузки в корне проекта выполните

```sh
npm run db:local:start
npm run db:migrate
npm run build
npm start
```

1. Проверьте [состояние базы](http://localhost:3000/health). Ожидается connected.
2. Нажмите «Подключить Gmail», выберите тестовый аккаунт из Google Cloud и разрешите чтение. Для показа используйте ящик с синтетическими письмами.
3. Проверьте адрес, до десяти входящих и раскрытие текста по нажатию на строку. Кнопка следующей страницы доступна, если Google вернул pageToken. Проверьте «Обновить» и сохранение статуса непрочитанного письма в Gmail.
4. «Отключить почту» удалит аккаунт с токеном и метаданными, завершит его сессии и запросит отзыв доступа. [Отзыв Google](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke) распространяется на разрешения этого пользователя для всего проекта. Если отзыв не подтверждён, проверьте [подключения Google](https://myaccount.google.com/connections).

### Конфигурация и диагностика

Заполните локальный .env по .env.example. Для почтовых маршрутов нужны PORT=3000, DATABASE_URL, GOOGLE_CLIENT_ID и GOOGLE_CLIENT_SECRET веб-клиента, GOOGLE_REDIRECT_URI=http://localhost:3000/auth/google/callback, SESSION_SECRET от 32 символов и отдельный TOKEN_ENCRYPTION_KEY из 64 hex-символов. PUBLIC_BASE_URL относится к кнопке демо, оставьте текущий адрес или пустую строку. Не направляйте туннель на порт 3000. При неполной конфигурации сервер укажет имена полей, почтовые маршруты будут выключены.

В Google Cloud должен быть включён Gmail API. При redirect_uri_mismatch сверьте точный callback с разрешённым URI веб-клиента. При отказе проверьте список тестовых пользователей и согласие на gmail.readonly. При истечении доступа пройдите вход заново. Не отправляйте для диагностики URL возврата, cookie, токены и реальные письма.

[Authorization Code Flow](https://developers.google.com/identity/protocols/oauth2/web-server) использует PKCE, offline, openid, userinfo.email и gmail.readonly. Одноразовый state живёт 10 минут, сессия после входа — час. Сессии хранятся в памяти одного процесса. Перезапуск требует нового входа. Вход проверяет подпись ID token, audience, подтверждённый email и адрес Gmail. Ключ аккаунта — провайдер и [Google sub](https://developers.google.com/identity/openid-connect/openid-connect). MAX ID остаётся пустым. Refresh token зашифрован AES-256-GCM, access token существует только в памяти. Завершение сессии само по себе не удаляет аккаунт.

- GET /auth/google начинает вход, GET /auth/google/callback обрабатывает возврат. POST /auth/google/disconnect принимает только запросы с локальным Origin и заголовком X-Mail-Action со значением disconnect.
- GET /api/account возвращает email. GET /api/messages принимает необязательный pageToken. GET /api/messages/:id принимает внешний ID из ранее полученного списка текущего аккаунта.
- [Список Gmail](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list) ограничен INBOX. [Детали Gmail](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get) запрашиваются в формате metadata для списка и full при открытии. Файлы отдельно не скачиваются. Для вынесенной текстовой части возможен дополнительный запрос. HTML преобразуется в простой текст без сохранения оформления. Тела писем не записываются в БД.

## Установка и разработка

Этот раздел нужен при первой установке или для работы с основным приложением на порту 3000.

На текущей машине для процесса бота подготовлен data/max-root.crt. При переносе проекта получите [корневой сертификат Минцифры](https://gu-st.ru/content/lending/russian_trusted_root_ca_pem.crt) по [рекомендациям MAX](https://dev.max.ru/docs-api) и проверьте через `openssl x509 -in data/max-root.crt -noout -fingerprint -sha256`. Проверенный отпечаток на дату настройки — `D2:6D:2D:02:31:B7:C3:9F:92:CC:73:85:12:BA:54:10:35:19:E4:40:5D:68:B5:BD:70:3E:97:88:CA:8E:CF:31`. Не отключайте TLS.

Для приложения нужен Node.js 24 LTS. Обычный `npm ci` устанавливает Node.js 24.24.0 в devDependencies проекта. Команды `npm run`, `npm test` и `npm start` автоматически используют эту версию. Системная команда `node -v` при этом может показывать v18. Если есть nvm, перед установкой можно выполнить `nvm install && nvm use` по файлу .nvmrc.

```sh
npm ci
./node_modules/.bin/node -v
cp -n .env.example .env
npm run dev
```

Если при установке через системный Node.js 18 появляются предупреждения EBADENGINE, проверьте, что локальная версия выше показывает v24.24.0. Для установки нужны devDependencies и разрешённые скрипты установки npm. Если они отключены, используйте Node.js 24 через nvm. При ошибке `node:util ... styleText` проверьте версию и запускайте сборку через `npm run build`.

Откройте [страницу проверки](http://localhost:3000/) и [GET /health](http://localhost:3000/health). Сервер слушает только 127.0.0.1. Пустой PORT означает 3000. При пустом DATABASE_URL сервер отвечает 200 с database=unconfigured. При настроенном подключении выполняет SELECT 1 и возвращает connected (200) или unavailable (503). Это проверка соединения, наличие таблиц проверяйте отдельно.

Для автоматической пересборки TS/CSS клиента запустите во втором терминале `npm run dev:frontend` и обновляйте страницу вручную. Перезапускайте сервер после изменения .env.

## PostgreSQL 16

### Текущая машина

Для проекта уже создан отдельный локальный кластер PostgreSQL 16 в `data/postgres` (исключён из Git). База и роль — `maxmail`, адрес — `127.0.0.1:55433`. Порт 5432 занят системным PostgreSQL. Миграции 0000 и 0001 применены. После перезагрузки компьютера выполните из корня проекта:

```sh
npm run db:local:start
npm run dev
```

Проверить состояние можно через `npm run db:local:status`, остановить базу — `npm run db:local:stop`. Команды используют /usr/lib/postgresql/16/bin/pg_ctl и предполагают уже созданный кластер. Не удаляйте data/ при очистке сборки. Docker Compose использует отдельное хранилище, запускать его на этом же порту одновременно нельзя.

### Новое окружение с Docker Compose

Для новой локальной базы можно выбрать POSTGRES_USER=maxmail, POSTGRES_DB=maxmail и POSTGRES_PORT=5432. PORT=3000 и PUBLIC_BASE_URL=http://localhost:3000 относятся к Express. Для внешнего доступа потребуется согласованный HTTPS-адрес.

Для POSTGRES_PASSWORD, SESSION_SECRET и TOKEN_ENCRYPTION_KEY сгенерируйте отдельные значения командой `openssl rand -hex 32` по одному разу на поле. В DATABASE_URL повторите пароль базы. Сохраняйте ключ шифрования при перезапусках. Не публикуйте .env и строку подключения.

Для Docker Compose v2 заполните в .env POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB и при необходимости POSTGRES_PORT (по умолчанию 5432). Используйте отдельный локальный пароль. В DATABASE_URL укажите те же параметры в формате `postgresql://USER:PASSWORD@127.0.0.1:PORT/DB`. Замените обозначения, специальные символы в логине и пароле кодируйте для URL. Для уже запущенного PostgreSQL достаточно DATABASE_URL с доступом к отдельной базе и правами на создание схем и таблиц. В таком случае пропустите команды docker.

```sh
docker compose up -d --wait db
npm run db:migrate
npm run dev
```

`docker compose down` сохраняет именованный том maildata. Параметры инициализации образа применяются при первом запуске с пустым томом. При изменении src/database/schema.ts выполните `npm run db:generate`, проверьте SQL в drizzle/ и примените `npm run db:migrate`. Миграции генерирует Drizzle Kit, выполняет Drizzle ORM через pg.


## Проверки и запуск сборки

```sh
npm run typecheck
npm test
npm run build
npm start
```

Тесты запускают локальный HTTP-сервер на свободном порту. Проверка ограничений PostgreSQL запускается только при наличии TEST_DATABASE_URL с отдельной тестовой базой после миграций. Сборка создаёт dist/ и public/assets/. Для запуска также нужен каталог views/.

## Устройство

- src/server.ts запускает Express, src/app.ts связывает EJS и src/routes с HTTP. frontend/ содержит vanilla TS и CSS, views/ — шаблон. shared/types/ задаёт метаданные и категории.
- src/database/ содержит подключение, схему и мигратор. users хранит внутренний UUID, необязательный MAX ID и настройку уведомлений, accounts — принадлежность, идентификатор провайдера, поле для зашифрованного refresh token и курсор, messages — метаданные, категорию и состояние уведомления. Тела писем не сохраняются.
- src/auth/ содержит OAuth, сессии и шифрование. src/providers/ реализует MailProvider для Gmail. src/database/mail.ts проверяет владельца через accounts.user_id и ID аккаунта из сессии. Уникальность (account_id, external_id) предотвращает дубликаты.
- tests/mail.test.ts использует синтетические данные и имитацию HTTP Google. Для полного запуска обоих тестов PostgreSQL примените миграции на отдельной тестовой БД и передайте её URL в TEST_DATABASE_URL. Без этой переменной они пропускаются.

## Ориентиры следующих этапов

Привязка к MAX, синхронизация, классификация и уведомления пока не реализованы. Не передавать переписку внешнему ИИ.

- [MAX Bot API](https://dev.max.ru/docs-api) на platform-api2.max.ru, Authorization в заголовке. Для разработки [GET /updates](https://dev.max.ru/docs-api/methods/GET/updates) без одновременного webhook, отправка через [POST /messages](https://dev.max.ru/docs-api/methods/POST/messages).
- [MAX Bridge](https://dev.max.ru/docs/webapps/bridge) через официальный скрипт https://st.max.ru/js/max-web-app.js при подключении Mini App. На сервере [проверять подпись initData](https://dev.max.ru/docs/webapps/validation) и свежесть auth_date до привязки MAX ID. Не доверять initDataUnsafe.
- [Официальный навык MAX](https://github.com/max-messenger/max-agents-skill) уже доступен в текущем Codex. Для другого окружения установите по README репозитория в ~/.agents/skills/max-messenger и откройте новую сессию. Версии сверяйте с [TypeScript SDK](https://github.com/max-messenger/max-bot-api-client-ts).
