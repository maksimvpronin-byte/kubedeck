# KubeDeck 3.4.0

[English](./README.md) | [Русский](./README.ru.md)

KubeDeck — настольная Kubernetes IDE для Windows, macOS и Linux. Она объединяет просмотр ресурсов, диагностику, работу с YAML, логи, терминалы, SSH, проброс портов и необязательный анализ через локальную LLM в одном Electron-приложении.

В Electron работает шлюз на Node. По умолчанию операции с кластером выполняет встроенный Go-процесс через client-go и системный `kubectl`.

## Основные возможности

- экран запуска, который открывается вместе с окном и показывает, что ещё грузится, с оценкой по времени прошлого запуска;
- несколько kubeconfig-файлов и кластеров с сохраняемым ручным порядком;
- фильтрация по namespace и глобальный поиск;
- именованные виды таблиц Pods, Deployments, StatefulSets, DaemonSets, Nodes и Services с локальным сохранением для каждого типа ресурсов;
- стандартные Kubernetes-ресурсы и CRD;
- редактирование YAML со сворачиваемыми секциями, dry-run и применение;
- Describe, Events, Problems и Related Resources с поддержкой Ingress, Traefik IngressRoute и маршрутов Gateway API;
- эндпоинты сервиса из EndpointSlice в сводке ресурса;
- логи Pod и Deployment с поиском и настраиваемой локальной историей (Настройки → Общие → История логов);
- общая сохраняемая нижняя рабочая область с изменяемой высотой для Pod Terminal и Node SSH;
- Port Forward;
- delete, restart, redeploy, scale, cordon, uncordon и drain, правка меток сразу на нескольких нодах; массовые действия уходят одним запросом, а массовый drain сначала кордонит все выбранные ноды;
- защищённый просмотр Kubernetes Secrets;
- метрики и кэш снимков ресурсов;
- история потребления CPU и RAM подов, записываемая во время работы KubeDeck, с линиями request и limit;
- необязательный анализ через OpenAI-совместимую локальную LLM с передачей истории потребления для оценки request/limit, в которую никогда не передаются Kubernetes-логи;
- русский и английский интерфейс;
- темы Midnight Blue, Nord Frost, Forest Teal, Plum Graphite, Warm Mocha, Steel Graphite, «Глубокий синий», Light и System.

## Поддерживаемые платформы

| Платформа | Архитектура | Формат | Статус |
|---|---:|---|---|
| Windows 10/11 | x64 | Portable EXE | Поддерживается |
| macOS | Apple Silicon (`arm64`) | DMG и ZIP | Поддерживается, сборка не подписана |
| Linux | x64 | AppImage | Поддерживается, сборка не подписана |
| macOS Intel | x64 | — | Пока не поддерживается |
| Linux | arm64 | — | Пока не поддерживается |

## Архитектура

| Слой | Технологии | Назначение |
|---|---|---|
| Desktop UI | Electron, React, TypeScript | Таблицы ресурсов, drawer, YAML, логи и терминалы |
| Runtime | Node.js + Go | Gateway, кэш и аудит в Electron, доступ к Kubernetes через Go |
| Kubernetes CLI | Системный `kubectl` | Describe, dry-run, apply, drain, другие команды CLI и чтения при отключённом прямом доступе |
| Терминал Pod | client-go | В резервном режиме Node используется `node-pty` |
| SSH | `ssh2` | Подключение к Kubernetes nodes |

Локальный Gateway слушает случайный порт на `127.0.0.1`. Каждый HTTP- и WebSocket-запрос требует session token.

## Требования

- Git;
- Node.js 22.12 или новее;
- npm;
- системный `kubectl` в `PATH` либо абсолютный путь к нему в Settings;
- доступ к Kubernetes-кластеру через kubeconfig.

Python, FastAPI, PyInstaller и встроенный `kubectl` не требуются.

### Windows

- Windows 10/11 x64;
- PowerShell 5.1 или новее.

При необходимости установите `kubectl`:

```powershell
winget install -e --id Kubernetes.kubectl
kubectl version --client
```

### macOS

- Mac с Apple Silicon;
- Xcode Command Line Tools;
- Homebrew;
- `kubectl`.

```bash
xcode-select --install
brew install node@22 kubectl
```

### Linux

- дистрибутив x64 с glibc 2.31 или новее (Ubuntu 20.04 и новее);
- `kubectl`;
- FUSE 2 (`libfuse2`) для прямого запуска AppImage. Если в дистрибутиве есть
  только FUSE 3, установите `libfuse2` либо распакуйте образ командой
  `./KubeDeck-<версия>-x86_64.AppImage --appimage-extract` и запустите
  полученный `AppRun`.

## Релизы и обновления

Собранные пакеты публикуются на
[странице релизов](https://github.com/maksimvpronin-byte/kubedeck/releases):
установщики EXE и MSI и portable-исполняемый файл для Windows, DMG и ZIP для macOS Apple
Silicon, AppImage для Linux x64. Каждый пакет собирает
`.github/workflows/release.yml` по тегу `v<версия>` теми же скриптами, что и
ручная сборка.

**About - Обновления** обращается к этой странице и показывает результат.
Приложение скачивает обновления по запросу. Для Windows MSI, Windows portable
и неподписанной сборки macOS возьмите новый пакет со страницы релизов.
Подпись описана в [инструкции для macOS](./docs/macos-signing.md).

## Быстрый старт

Клонируйте репозиторий и установите зафиксированные зависимости из корня проекта.

### Windows

```powershell
git clone https://github.com/maksimvpronin-byte/kubedeck.git
cd kubedeck
npm.cmd ci --no-audit --no-fund
npm.cmd run dev
```

В PowerShell используйте `npm.cmd`, чтобы не зависеть от ограничения Execution Policy для `npm.ps1`.

### macOS

```bash
git clone https://github.com/maksimvpronin-byte/kubedeck.git
cd kubedeck
npm ci --no-audit --no-fund
npm run dev
```

Не переносите `node_modules` между операционными системами: KubeDeck использует нативную зависимость `node-pty`.

Для разработки, тестов и упаковки нужен Go 1.26.4. Команда `npm run dev` собирает Go-процесс автоматически.

## Проверка проекта

Полный source gate:

```bash
npm run verify
```

Отдельные команды:

| Задача | Команда |
|---|---|
| Lint | `npm run lint` |
| Проверка форматирования | `npm run format:check` |
| Проверка TypeScript | `npm run typecheck` |
| Renderer-тесты | `npm run test:renderer` |
| Gateway-тесты | `npm run test:gateway` |
| Production build | `npm run build` |
| Проверка Gateway и Go release | `npm run verify:release` |

## Сборка пакетов для Windows

```powershell
npm.cmd run package:win
```

Если зависимости ещё не установлены:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass `
  -File .\scripts\build-portable-windows.ps1 `
  -InstallNpmDeps
```

Сборщик проверяет Gateway и Go release contract, подготавливает нативные модули, запускает проверки исходников и проверяет все три пакета.

Результат:

```text
apps\desktop\release\KubeDeck-Setup-3.4.0-x64.exe
apps\desktop\release\KubeDeck-Setup-3.4.0-x64.msi
apps\desktop\release\KubeDeck-Portable-3.4.0-x64.exe
```

MSI устанавливает KubeDeck для всех пользователей и требует прав администратора. Для обновления установите новый MSI. Установщик EXE поддерживает обновление из приложения.

## Сборка для macOS Apple Silicon

```bash
npm run package:mac
```

Результаты:

```text
apps/desktop/release/KubeDeck-3.4.0-arm64.dmg
apps/desktop/release/KubeDeck-3.4.0-arm64.zip
```

macOS-сборка не подписана Apple Developer ID и не notarized. При первом запуске используйте Finder → Applications → Control-click по KubeDeck → Open.

## Сборка для Linux x64

```bash
npm run package:linux
```

Результат:

```text
apps/desktop/release/KubeDeck-3.4.0-x86_64.AppImage
```

Сборщик запускает полный source gate, пересобирает `node-pty` под Electron, создаёт AppImage и проверяет release payload. AppImage не подписан.

## Решение сетевых проблем

Ошибки `ECONNRESET` или `fetch failed` во время `npm ci` либо загрузки Electron означают обрыв соединения с сетью, proxy или registry. Повторите установку с проверкой кэша и увеличенными таймаутами:

```powershell
npm.cmd cache verify
npm.cmd ci `
  --no-audit `
  --no-fund `
  --prefer-offline `
  --fetch-retries=5 `
  --fetch-retry-mintimeout=20000 `
  --fetch-retry-maxtimeout=120000 `
  --fetch-timeout=300000
```

Если Node.js должен использовать proxy-переменные для загрузки Electron, включайте поддержку environment proxy только для процесса загрузки. Не оставляйте её включённой для тестов локального Gateway.

## kubectl и kubeconfig

KubeDeck использует `kubectl` из `PATH` либо абсолютный путь к исполняемому файлу, указанный в Settings.

Настройка прямого доступа переключает списки, watch, логи, чтение YAML, cordon и uncordon между client-go и системным `kubectl`. Терминал, exec, Secret и проброс портов используют API в обоих режимах Go. Для диагностики запустите приложение с `KUBEDECK_CLUSTER_BACKEND=node`. Проверить выбор можно в `/migration/status`.

```bash
kubectl version --client
kubectl --kubeconfig /path/to/config get nodes
```

Kubeconfig-файлы, импортированные через интерфейс, копируются в каталог данных приложения. Исходный файл не изменяется.

## Данные приложения

Windows:

```text
%APPDATA%\KubeDeck\
├── config.json
├── kubeconfigs\
└── logs\
    ├── desktop.log
    └── kubectl.log
```

macOS:

```text
~/Library/Application Support/KubeDeck/
├── config.json
├── hostkeys.json
├── kubeconfigs/
└── logs/
    ├── desktop.log
    └── kubectl.log
```

Linux:

```text
~/.config/KubeDeck/
├── config.json
├── hostkeys.json
├── kubeconfigs/
└── logs/
    ├── desktop.log
    └── kubectl.log
```

`hostkeys.json` хранит подтверждённые SSH host keys и создаётся с правами `0600`.

## Безопасность

- Gateway доступен только на `127.0.0.1`;
- каждый HTTP- и WebSocket-запрос требует session token;
- SSH host keys проверяются: неизвестный хост требует явного подтверждения, изменившийся ключ отклоняется;
- Kubernetes Secrets и LLM API key не записываются в логи;
- опасные операции требуют подтверждения;
- команды запускаются через массивы аргументов без shell-интерполяции;
- контекст LLM очищается перед отправкой;
- release-сборки не содержат Python runtime и встроенный `kubectl`.

## Документация

- [Release notes 3.4.0](./docs/releases/RELEASE_NOTES_3.4.0.md)
- [План ускорения таблиц, панелей и поиска после перехода на Go](./docs/go-runtime-performance-plan.md)
- [План развития Go-ядра после 3.1.0](./docs/go-runtime-next-plan.md)
- [Производительность интерфейса и лимиты истории логов](./docs/ui-performance-plan.md)
- [Regression checklist 3.4.0](./docs/releases/REGRESSION_CHECKLIST_3.4.0.md)
- [Статус миграции на Node](./NODE_MIGRATION_PROGRESS.md)
- [Лицензии сторонних компонентов](./docs/third-party-notices.md)

## Лицензия

KubeDeck распространяется по [Apache License, Version 2.0](./LICENSE).

Название «KubeDeck», логотип и иконки приложения лицензией не покрываются и
остаются собственностью правообладателя. Форки и производные работы должны
распространяться под другим именем. См. [NOTICE](./NOTICE).

Лицензии сторонних компонентов перечислены в
[docs/third-party-notices.md](./docs/third-party-notices.md).
