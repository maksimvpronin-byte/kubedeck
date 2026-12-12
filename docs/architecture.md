# KubeDeck Architecture

Архитектура KubeDeck 3.x после перехода на Go. История переноса публичного Gateway с Python на Node сохранена в `NODE_MIGRATION_PROGRESS.md`.

## Process model

KubeDeck состоит из двух runtime-процессов:

- Electron main process создаёт окно, владеет локальным Node Gateway, системными диалогами и ограниченным IPC;
- изолированный React renderer отображает UI и обращается к gateway через HTTP/WebSocket.

Node Gateway работает внутри Electron main process и слушает случайный порт на `127.0.0.1`. Для доступа к Kubernetes он запускает `kubedeck-cluster`. Приватный HTTP/WebSocket API Go-процесса использует отдельный сеансовый токен и регистрацию поколения kubeconfig. Отключение кластера или замена файла отменяет запросы и потоки старого поколения.

Renderer получает `{ baseUrl, token }` через preload bridge. `contextIsolation` включён, `nodeIntegration` выключен. Текущее решение по Chromium sandbox и его ограничения фиксируются в `docs/security.md`.

## Request flow

```text
React renderer
  -> preload IPC: получить адрес и session token
  -> HTTP/WebSocket на 127.0.0.1
  -> Node Gateway route
  -> ConfigStore / AuditStore / KubectlRunner / session manager
  -> Go (client-go, kubectl) либо локальные сервисы Node (ssh2, LLM)
```

Все HTTP-запросы, кроме `GET /health`, требуют `X-KubeDeck-Token`. WebSocket использует тот же token. Gateway проверяет Origin, а session token генерируется заново при каждом запуске приложения.

Запрос заканчивается либо ответом, либо отменой: закрытие соединения до записи ответа снимает kubectl-процессы маршрутов с веером вызовов (списки ресурсов, search, problems, overview, related) и не даёт стартовать оставшимся. Общие кэши и фоновые задачи это переживают — подробности в `docs/api.md`.

## Storage

Локальные данные хранятся в каталоге KubeDeck внутри системного app-data:

- Windows: `%APPDATA%\KubeDeck`;
- macOS и fallback окружения: путь вычисляется Electron либо `~/.kubedeck` для standalone Node-контекста.

Основные данные:

- `config.json` — настройки и список кластеров;
- `kubeconfigs/` — импортированные kubeconfig-файлы, редактируемые из Settings (атомарная запись, права 0600, копия предыдущей версии в `.bak`);
- `logs/` — desktop/backend diagnostic logs;
- `terminals/` — временные shell scripts, когда они нужны platform integration.

Resource Snapshot Cache, история потребления подов, watch events, terminal, SSH и port-forward sessions хранятся только в памяти процесса. Каталог `metrics/` создаётся, но между запусками ничего не хранит: история существует в пределах одного запуска и ограничена окном в 24 часа, а файлы, оставшиеся от предыдущих версий, удаляются при старте.

## Backend boundaries

Ключевые модули `apps/desktop/src/main/backend`:

- `gateway.ts` — HTTP/WebSocket composition root и lifecycle сервисов;
- `config/` — пути, валидация и сохранение конфигурации;
- `kubectl/` — безопасная сборка команд, spawn без shell, timeout и output limits;
- `clusterClient/` — запуск и контроль Go-процесса, регистрация кластеров и передача запросов. `api/` обслуживает резервный режим Node.
- `routes/` — HTTP handlers по функциональным областям;
- `cache/` — in-memory snapshots ресурсов;
- `watch/` — подписки, инвалидация снимков, события WebSocket. Go выполняет LIST/WATCH через client-go либо запускает kubectl в режиме чтения через CLI.
- `terminal/` — проксирование Pod Terminal к remotecommand в Go. Для резервного режима сохранён `node-pty`.
- `ssh/` — Node SSH sessions через `ssh2`;
- `portForward/` — реестр сеансов, открытых Go на 127.0.0.1. PID обозначает общий процесс helper.
- `resources/` — нормализация строк таблиц, метрики, кэш `kubectl api-resources` (доступные ресурсы и их scope) и история потребления подов: сэмплы снимаются самим KubeDeck, складываются в пятиминутные бакеты и живут в памяти в пределах одного запуска;
- `resources/normalizers/` — по файлу на семейство ресурсов (`pod`, `node`, `workload`, `network`, `rbac`, `misc`) поверх общих примитивов чтения манифеста в `primitives.ts`. Единственная точка входа — `index.ts`: он держит таблицу `resource → normalizer` и экспортирует `normalizeResourceItems`, поэтому вызывающая сторона импортирует `resources/normalizers` и не знает о разбиении;
- `search/`, `problems/`, `relations/` — diagnostic engines; `relations/` строит связи от целевого объекта по манифесту и обратные связи через discovery, поэтому CRD-маршруты (Traefik, Gateway API) опрашиваются только на кластерах, где они установлены;
- `llm/` — sanitization, context, prompts и OpenAI-compatible client;
- `audit/` — bounded metadata audit без содержимого Secret.

`gateway.ts` является composition root, но бизнес-логика и построение kubectl-команд должны оставаться в специализированных модулях.

## Kubectl transport

По умолчанию Go обращается к API через client-go. Для YAML, describe, большинства действий над ресурсами и чтений при отключённом directApi требуется системный `kubectl` из Settings или PATH. Установщик его не содержит.

В режиме Go операции с Secret, проверка доступа, exec, терминал и проброс портов используют API независимо от directApi. Параметр окружения `KUBEDECK_CLUSTER_BACKEND=node` действует при запуске. Автоматического повтора записи через другого исполнителя нет.

Gateway проверяет подтверждения, строит команды и передаёт их Go. Основные ограничения CLI

- запуск без shell;
- timeout и остановку дочерних процессов;
- ограничение stdout/stderr;
- безопасный command preview;
- классификацию ошибок;
- redaction чувствительных данных;
- передачу YAML через stdin.

Долгоживущие watch, terminal и port-forward процессы имеют отдельных владельцев lifecycle и останавливаются при удалении кластера или завершении приложения.

## Shared code

`apps/desktop/src/shared` — модули, которые нужны обоим процессам. Main компилирует их в `dist/shared`, renderer вбирает в бандл. Сейчас там `formatQuantity.ts`, и он держит **два** формата величин, потому что их действительно два:

- дисплейный (`31.38 GiB`, `1.5 cores`, `250m`) — то, что читает человек: подписи, тайлы Overview, легенда графика, промпт LLM;
- нотация Kubernetes (`403840Ki`, `1500m`, `2`) — то, что печатает `kubectl top`, что хранит сэмплер и что показывает колонка usage; лимит рядом с показанием обязан быть в той же нотации, иначе одна полоса читается двумя способами.

## Renderer structure

Renderer находится в `apps/desktop/src/renderer`:

- `App.tsx` — composition и orchestration верхнего уровня: держит состояние и связывает hooks, а разметку собирает из `AppSidebar` (дерево ресурсов), `AppTopbar` (namespace-скоуп, поиск, статус), `AppSectionRouter` (какая поверхность соответствует выбранной секции) и `AppResourceWorkspace` (правая колонка с табами и дровером);
- `api.ts` — единый HTTP/WebSocket client;
- `components/` — resource tables, drawer tabs, panels и modals;
- `hooks/` — UI lifecycle и persisted state;
- `utils/` — чистые функции;
- `locales/` — русская и английская локализация;
- `styles/` — темы и стили приложения.

Ленивые панели — About, Help, Overview, Port forwards, Problems, Settings — объявлены в `AppSectionRouter`, а не в `App.tsx`: граница чанка идёт по тому модулю, который решает, какая панель нужна. `PodDrawer` и `BottomTerminalPanel` объявлены там, где монтируются. Все они проходят через общий `LazySurface` — boundary, сбрасывающийся при навигации, поверх Suspense-фолбэка.

Переключение кластеров живёт в `ClusterRail` — вертикальном рельсе иконок слева от resource navigation. Рельс показывает по одной кнопке на кластер в порядке из `config.clusters`, отмечает активный, открывающийся и недоступный кластер и содержит кнопку импорта kubeconfig. Переименование и удаление кластеров остаются в Settings.

`PodDrawer` координирует вкладки ресурса, а специализированные компоненты владеют Summary, YAML, Describe, Events, Related, Logs и Secret UI. Pod Terminal и Node SSH открываются из drawer в общей нижней `BottomTerminalPanel`.

Нижняя terminal workspace хранит до пяти Pod/SSH targets, оставляет неактивные сессии смонтированными при переключении ресурсов и вкладок и закрывает их только по явному действию, удалению кластера или завершению приложения. Высота панели изменяется Pointer Events или клавиатурой, ограничивается доступным размером окна и сохраняется в локальном UI state. Пароли и passphrase для SSH остаются только в state живого renderer-компонента и не записываются в persisted UI state.

## Cache and live refresh

Resource list responses могут сохраняться в `ResourceSnapshotCache`. Manual refresh обходит cache. Mutating actions, YAML apply и watch events инвалидируют соответствующие snapshots.

Для активной таблицы renderer создаёт watch subscription. `kubectl watch` публикует нормализованные события через локальный WebSocket, после чего renderer выполняет debounced silent refresh. Периодический polling остаётся fallback-механизмом.

Строки таблицы принадлежат scope `(cluster, resource, namespace selection)`. При смене scope renderer очищает строки до отправки запроса, поэтому прерванная или неудачная загрузка не может оставить на экране данные другого namespace. Silent refresh от watch не прерывает выполняющуюся загрузку того же scope: события коалесцируются в один trailing refresh после её завершения. Прерывание остаётся только за ручным refresh и за сменой scope.

## Contract ownership

Все 60 публичных маршрутов принадлежат Node. В `/migration/status` режим `mixed` означает работу Node Gateway с Go. Исполнитель и транспорт перечислены в `clusterRuntime`.

Изменение request/response shape требует синхронного обновления типов renderer/main и соответствующего contract test. План 2.1 предусматривает перенос общих публичных контрактов в `@kubedeck/shared-types`.

## Packaging

- Desktop runtime: Electron 43.8.3, Chromium 150.0.7871.250, Node 24.22.0;
- Windows: Electron portable x64;
- macOS: unsigned arm64 DMG и ZIP;
- main, preload и renderer компилируются из TypeScript;
- production payload не содержит Python/FastAPI runtime и встроенного kubectl;
- `node-pty` является platform-native dependency и должен собираться для целевой платформы.

Актуальные команды и release gate описаны в `README.md` и `docs/release-checklist.md`.
