# Категории почты в HTTP API

API доступен на локальном Express после входа Google в обычном внешнем браузере. Базовый адрес — `http://localhost:3000`. Используйте относительные пути с того же origin и cookie текущей сессии. В [Mini App](max-mini-app-auth-api.md) используются отдельная сессия MAX и тот же формат писем. Публичное демо на 3001 этих маршрутов не имеет.

## Контракт письма

| Поле | Значение |
| --- | --- |
| `externalId` | Строковый ID Gmail в пределах текущего аккаунта, от 1 до 128 латинских букв, цифр, знаков `_` или `-` |
| `category` | Итоговое значение для API и нового уведомления MAX |
| `automaticCategory` | Результат автоматической сортировки даже при ручной правке |
| `categorySource` | `auto` при отсутствии правки, иначе `manual`, даже если совпадает с автоматическим выбором |

| ID | Строка в MAX |
| --- | --- |
| `dean` | Деканат и приказы |
| `education` | Учёба и лабы |
| `events` | Мероприятия |
| `lms` | Уведомления LMS |
| `other` | Прочее |

Сервер применяет пять учебных категорий. Сначала учитывается ручной выбор, затем результат DeepSeek при его наличии. Резервные правила проверяют сначала From, затем Subject. Регистр, ё/е и число пробелов не влияют. Внутри поля выигрывает самая длинная совпавшая фраза без знака окончания `*`, при равенстве действует порядок таблицы. Без совпадений возвращается `other`. Классификация не меняет метки Gmail.

## Согласие и сортировка

- `GET /api/max` дополнительно возвращает `aiEnabled` (согласие для текущего почтового аккаунта, по умолчанию false) и `aiAvailable` (наличие ключа и допустимый формат адреса и модели на сервере).
- `POST /api/ai/consent` принимает JSON `{"consent":true}` или `{"consent":false}` и возвращает `{"aiEnabled":true}` или `{"aiEnabled":false}`. Без ключа включение возвращает 503. Отзыв доступен и без ключа. Уже назначенные серверные категории сохраняются.
- `POST /api/ai/sort` для редактируемых профилей принимает `ids` (1–20 ID писем своего ящика) и `groups` (2–20 категорий с полями `id`, `name`, `description`, `words`, включая `other`). Возвращает `results` с парами `id` и `category`. Без согласия или ключа возвращает 403, для неизвестного письма 404, при ошибке провайдера 503. Запись серверных категорий этот метод не меняет.
- Оба POST требуют авторизованную сессию, Origin и X-CSRF-Token. Заголовки берутся на сервере. DeepSeek через ProxyAPI получает только имя и адрес отправителя, тему и определения категорий. Для «Почты MAX» сортировка запускается при загрузке страниц и синхронизации новых писем. При отсутствии согласия или сбое API для новых писем работают резервные правила.

## Чтение

Примеры синтетические. `GET /api/messages` возвращает до 10 входящих в порядке Gmail. Если есть `nextPageToken`, запросите `GET /api/messages?pageToken=page2`, кодируя значение как параметр URL.

```json
{
  "messages": [{
    "externalId": "demo-1", "sender": "news@lms.example.invalid",
    "subject": "Лабораторная", "receivedAt": "2026-12-26T08:00:00.000Z",
    "unread": true, "category": "lms", "automaticCategory": "lms", "categorySource": "auto"
  }],
  "nextPageToken": "page2"
}
```

`GET /api/messages/demo-1` требует уже сохранённых метаданных владельца и загружает текст из Gmail. Сам GET не меняет статус прочтения.

После отображения текста клиент отправляет `POST /api/messages/demo-1/read` с JSON `{}`, Origin и X-CSRF-Token. Ответ `{"externalId":"demo-1","unread":false}` подтверждает снятие UNREAD с одного письма. Без доступа к этому письму возвращается 404. При недостаточном разрешении Gmail возвращается 409, требуется повторный вход с gmail.modify.

```json
{
  "externalId": "demo-1", "sender": "news@lms.example.invalid",
  "subject": "Лабораторная", "receivedAt": "2026-12-26T08:00:00.000Z",
  "text": "Тест", "category": "lms", "automaticCategory": "lms", "categorySource": "auto"
}
```

`POST /api/messages/saved` принимает `{"ids":["demo-1"]}` (1–300 ID, JSON до 48 КиБ). Нужны те же заголовки, что для PATCH. Возвращает только найденные локальные метаданные владельца, без текста и флага прочтения. Сопоставляйте по ID.

```json
{"messages":[{"externalId":"demo-1","sender":"news@lms.example.invalid","subject":"Лабораторная","receivedAt":"2026-12-26T08:00:00.000Z","category":"lms","automaticCategory":"lms","categorySource":"auto"}]}
```

## Исправление и сброс

Получите поле `csrf` через `GET /api/max` в той же сессии. Привязка бота для исправления не требуется. Браузер передаёт Origin автоматически. Для HTTP-клиента нужны сессионная cookie, `Origin: http://localhost:3000`, `Content-Type: application/json` и `X-CSRF-Token` из этого ответа. Не записывайте токен в журналы.

```js
const settings = await fetch('/api/max');
if (!settings.ok) throw new Error(String(settings.status));
const { csrf } = await settings.json();
async function correct(id, category) {
  const response = await fetch('/api/messages/' + encodeURIComponent(id) + '/category', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    body: JSON.stringify({ category })
  });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}
await correct('demo-1', 'education');
```

`PATCH /api/messages/demo-1/category` принимает ровно одно поле, до 1 КиБ, без query. Для `{"category":"education"}` ответ HTTP 200 имеет вид

```json
{"externalId":"demo-1","category":"education","automaticCategory":"lms","categorySource":"manual"}
```

`{"category":"other"}` вручную выбирает «Прочее». Для сброса передайте `{"category":null}` или вызовите `await correct('demo-1', null)`. Ответ HTTP 200 после сброса

```json
{"externalId":"demo-1","category":"lms","automaticCategory":"lms","categorySource":"auto"}
```

Повтор той же правки безопасен. PATCH работает только с PostgreSQL. Изменение, зафиксированное до выбора задания или повторной попытки, попадёт в уведомление. Во время отправки правка может ждать освобождения строки. Уже отправленные сообщения сохраняются без изменений.

## Ошибки

| HTTP | Действие |
| --- | --- |
| 400 | Проверить ID, JSON, размер и значение. Лишние поля, включая идентификаторы владельца, запрещены |
| 401 | Войти в Gmail заново и получить новый CSRF |
| 403 | Проверить Origin, CSRF и отсутствие query у PATCH/POST. При чтении возможен отказ Google |
| 404 | Чужое и отсутствующее письмо дают одинаковый ответ PATCH `{"error":"Письмо не найдено."}`. При чтении письмо могло исчезнуть из Gmail |
| 429, 503 | Повторить позже при ограничении Google или временной недоступности сервиса |

Для автоматической проверки без клиента см. [команды бэкенда](../README.md#backend-checks).
