# CRM — инструкция для Claude Code

Рабочая CRM IT-команды: проекты = обслуживаемые организации (Минфин, СДЭК, университет…), внутри — задачи (название + описание обязательны), фильтр задач по статусу; канбан, Гант, IT-заявки с SLA, клиенты и воронка сделок, учёт времени, финансы, дашборд.
Интерфейс и все тексты — **на русском**. Общение с владельцем — на русском, кратко и по делу.

## Как устроена работа
- Claude Code работает **на компьютере владельца** (локальная копия репозитория). Боевой сервер (https://crm.bakr.pro) здесь недоступен и не трогается.
- Порядок: правка → проверка локально → коммит → `git push` в `main`. Владелец сам обновляет сервер (`git pull && ./deploy.sh` на VPS) и проверяет.
- **Не запускай** `./deploy.sh`, `./install.sh`, `docker compose` — это команды для сервера.
- Каждое законченное изменение — отдельный коммит с понятным сообщением на русском. Перед `git push` покажи владельцу, что изменилось (кратко, списком), и пушь после его «ок», если он не просил пушить сразу.
- Перед работой: `git pull`, чтобы не разойтись с GitHub.
- Схема БД на сервере обновляется сама при запуске (миграции в `server/src/db.js`), поэтому любые изменения структуры — только новой миграцией (см. ниже). Данные на сервере терять нельзя.

## Проверка перед пушем
1. `cd client && npm run build` — без ошибок.
2. Сервер стартует на тестовой базе (`server/dev-data`) и `curl localhost:3001/api/health` отвечает `{"ok":true}`.
3. Затронутый сценарий проверен (в браузере на http://localhost:5173 или через curl по API).

## Стек
- `server/` — Node.js 22 (ESM), Express 5, встроенный `node:sqlite` (`DatabaseSync`), JWT в httpOnly-cookie, bcryptjs. Без ORM.
- `client/` — React 19 + Vite + Tailwind 4, react-router, lucide-react (иконки), recharts (графики). Сборка кладётся в `server/public`.

## Команды (локально)
```bash
# первый запуск
cd server && npm install && DATA_DIR=./dev-data npm run seed   # тестовая база с демо-данными (admin@demo.ru / demo12345)
cd client && npm install

# разработка (горячая перезагрузка) — два процесса
cd server && DATA_DIR=./dev-data PORT=3001 npm run dev          # API на :3001
cd client && VITE_API=http://localhost:3001 npm run dev         # UI на http://localhost:5173

cd client && npm run build                                      # проверка сборки
cd server && DATA_DIR=./dev-data npm run seed -- --force        # пересоздать тестовую базу
```

На сервере (делает владелец, не Claude Code): `cd /opt/crm && git pull && ./deploy.sh`.

## Устройство кода
- `server/src/db.js` — базовая схема v0 (CREATE TABLE IF NOT EXISTS — **не менять**) + **миграции** (массив `MIGRATIONS`, версия в `PRAGMA user_version`).
  Любая новая колонка/таблица/индекс — ТОЛЬКО новой миграцией в конец массива (миграции выполняются и на новых базах). Для колонок используй хелпер `addColumn(d, table, col, def)`. Старые миграции не редактируй.
  SQLite `LIKE` не понимает регистр кириллицы — для поиска используй функцию `ulower()`.
- `server/src/routes.js` — собирает REST API под `/api` из модулей `server/src/routes/*.js` по темам (auth, clients, tasks, tickets, companies, deals, invoices, admin, documents, infra, portal, import, reports, time, dashboard) и содержит обработчик ошибок. Общие хелперы — `routes/shared.js`; расчёт сумм — `src/calc.js`. Новые маршруты добавляй в модуль своей темы. Хелперы: `wrap` (ошибки → JSON), `pick(body, FIELDS)` (белый список полей — новые поля добавляй в соответствующий `*_FIELDS`), `insert/update`, `logActivity`. Права: `requireRole('admin','manager')`.
- `server/src/auth.js` — сессии, роли `admin | manager | member`; клиенты из личного кабинета — отдельная таблица `portal_users` (токен с `pid`), им доступны только `/api/portal/*`. Шифрование секретов базы знаний — `encryptSecret/decryptSecret`.
- Двухфакторка (`server/src/totp.js`, проверка — `checkSecondFactor` в `auth.js`, маршруты `/auth/2fa*` в `routes/auth.js`, интерфейс — `components/TwoFactor.jsx`): вход в два шага (`/auth/login` → `ticket` → `/auth/login/code`), обязательна для сотрудников (`app_settings.twofa_required`, `'0'` — выключено; в тестовой базе после `seed` выключена). Действие, требующее кода, — `requireCode(req)` на сервере и `<CodeModal action={(code) => …}>` на клиенте; так открываются секреты базы знаний (`POST /kb/:id/secret`). Поля `totp_*` не должны попадать в ответы API (`publicUser`). Аварийно: `create-admin` сбрасывает двухфакторку администратора.
- `server/src/audit.js` — история изменений (пишется автоматически в `update()` для таблиц из `TRACKED`) и корзина: удаляй через `trashDelete(entity, table, id, title)` — снимок со всеми зависимыми строками, восстановление из «Настройки → Корзина».
- `server/src/routes/messengers.js` — Telegram (бот, Bot API) и WhatsApp (Green API): **long polling** без вебхуков (работает и на сервере в локальной сети). Входящее сообщение → новая заявка (`tickets.messenger_chat_id`) или комментарий в открытую заявку (`ticket_comments.inbound/channel/delivery`); ответ сотрудника с `to_client: true` уходит клиенту. Уведомления сотрудникам — через того же бота (`users.tg_chat_id`, привязка в профиле): новые заявки, назначения, упоминания, сообщения клиентов, просроченный SLA (`runSlaAlerts` в `tick()`). Настройки — «Настройки → Интеграции», ключи в `app_settings`. Для локальной проверки: `TG_API_BASE` — адрес поддельного Bot API, `MESSENGERS=off` — не запускать опрос.
- `server/src/routes/site.js` — заявки с сайта: `POST /api/public/site/<ключ>` и скрипт `<ключ>.js` для сайта (формы Битрикс24 и Contact Form 7). Маршруты без входа — только в `publicApi`, он подключается в `index.js` отдельно от `api`. Ключ — `app_settings.site_form_key`, пометка заявки — `tickets.source = 'site'`.
- `server/src/roadmaps.js` (разбор списка функций), `routes/roadmaps.js`, `client/src/pages/Roadmaps.jsx` — дорожные карты проектов (`/roadmaps`): карта → модули → функции. Доступ — `mapFor()`/`itemFor()`: закрытая карта для посторонних отвечает 404, уведомления уходят только тем, кому карта видна (`notify()`), в общую ленту `activity` карты не пишутся. Раскладка схемы — `client/src/lib/roadmapLayout.js`.
- Продажи → обслуживание: `deals.deal_type` (`once` | `monthly`; у ежемесячной сумма сделки = абонплата за месяц, разовые и ежемесячные суммы не складывать). Выигранная ежемесячная сделка создаёт договор — `ensureContract` в `routes/deals.js`. `support_contracts.hours_limit = 0` — без ограничения. Раздел «Абонентка» — `/service` (`pages/Service.jsx`), состояние месяца берётся из `/closing`.
- Плотность: класс `html.compact` (профиль, `crm.density`), размеры — в конце `client/src/index.css`. `try.sh` и `server/src/demo.js` — проба ветки на сервере с демо-данными и возвратом. `demo-clean.js` (`./try.sh clean`) удаляет только демо-записи; меняешь `demo.js` — поправь и его.
- `server/src/recurrence.js` — расчёт дат повторения (задачи, счета); планировщик — `tick()` в `index.js` (каждые 10 минут).
- `server/src/docgen.js` — документы по шаблонам Word в стиле Битрикс24 (`{DocumentNumber}`, `{ProductsProductName}`, модификаторы `~W=Y`, картинки-метки печать/подпись/QR), PDF через LibreOffice (`soffice`, в Docker-образе), УПД — XML ФНС 5.03 (windows-1251). Шаблоны грузятся через «Настройки → Шаблоны документов» и в репозиторий не кладутся.
- `client/src/lib/` — `api.js` (fetch-обёртка), `store.jsx` (контекст: user, users, clients, projects, таймер, `toast`, `bump()` — перезагрузить данные после изменения, `useLoad(url)`), `format.js` (даты/деньги/длительности, `parseDate` для дат SQLite в UTC), `constants.js` (статусы, приоритеты, цвета, подписи).
- `client/src/components/ui.jsx` — UI-кит (Button, Modal, Drawer, Popover, Select, Field, StatusDot, Progress, AvatarStack, Stat…). Новые экраны собирай из него.
- `client/src/pages/*` — страницы. Маршруты — `client/src/App.jsx`, меню — `NAV` в `lib/menu.js`. Администратор скрывает пункты у сотрудника в «Команде» (`users.hidden_menu`, проверка `menuVisible`); скрытый раздел не открывается и по ссылке (`guard` в `App.jsx`), но API не ограничивается.
  Разделы-хабы (`components/Hub.jsx`): «Финансы» `/finance/:tab` (счета, доходы и расходы, отчёты), «ИТ-инфраструктура» `/infra/:tab` (оборудование, база знаний), «Настройки» `/settings/:tab` (профиль, команда, компании, шаблоны, каталог, интеграции, корзина). Календарь, учёт времени и повторяющиеся задачи/счета — вкладки «Проектов» (`/projects?view=…`). Старые адреса (`/invoices`, `/kb`, `/time`…) перенаправляются в `App.jsx` — не дублируй одну информацию в нескольких разделах.

## Тесты, CI, мониторинг
- `cd server && npm test` — автотесты (`server/test/*.test.js`, встроенный `node:test`): НДС и суммы, сумма прописью, повторения, УПД XML, интеграционный тест API на пустой временной базе. Меняешь расчёты, документы или даты — добавь/поправь тест.
- GitHub Actions (`.github/workflows/ci.yml`) на каждый push: тесты сервера + сборка клиента.
- `scripts/monitor.sh` — для cron на сервере (раз в 5 минут): проверяет `/api/health` и свободное место, при смене состояния шлёт в Telegram (`TG_TOKEN`, `TG_CHAT` в `/opt/crm/.monitor.env`). Описание — в шапке скрипта.
- Фронтенд: страницы подгружаются лениво (`lazy` в `App.jsx`), PWA — `client/public/manifest.webmanifest` и `sw.js` (API не кэшируется).
- Упоминания `@Имя` в комментариях задач/заявок → таблица `notifications` (колокольчик), шаблоны задач — `task_templates` («Настройки → Шаблоны задач»).

## Стиль
- Дизайн: светлый, белые карточки `rounded-2xl border-line`, кнопки-«пилюли» (`.chip`), акцент — зелёный `brand` (главные действия) и фиолетовый `violet` (таймер, фокус). Токены цветов — в `client/src/index.css` (`@theme`).
- Даты в БД: дни — `YYYY-MM-DD`, моменты времени — ISO UTC. На клиенте форматируй через `format.js`, «сегодня» — `todayStr()`, не `toISOString().slice(0,10)` (сдвиг часового пояса, сервер в UTC, пользователи в МСК).
- Деньги — рубли, `fmtMoney` / `fmtMoneyShort`.
