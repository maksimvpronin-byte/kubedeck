# Карта операций Gateway после 3.1.0

Сверено 13 декабря 2026 года по [диспетчеру Gateway](../apps/desktop/src/main/backend/gateway.ts), [реестру исполнителей](../apps/desktop/src/main/backend/clusterClient/runtime.ts) и [обработчикам Go](../apps/cluster-go/cmd/kubedeck-cluster/main.go). Описана локальная версия с этапом 05. Фактический выбор для запущенного приложения доступен в `/migration/status`.

## Когда нужен kubectl

Частота ниже описывает условие запуска, без предположений о числе пользователей. Стоимость указана в запусках внешнего процесса для Go с включённым прямым доступом. При отключении настройки чтения, Watch, YAML и самостоятельные операции cordon и uncordon используют CLI. У клиента Go один долгоживущий процесс. Точный набор прав зависит от ресурса, области и admission-политик. Указаны основные обращения к API.

| Операция | Частота | Запуски CLI | Права и зависимость от формата |
| --- | --- | ---: | --- |
| Открытие, namespaces, discovery, готовность | Подключение, сброс кэша, проверка доступности | 0 | list namespaces, GET discovery и readyz |
| Таблица, Watch | Загрузка, смена области, переподключение | 0 | list, watch соответствующего ресурса |
| Overview, Problems, Search, Related | Запрос панели, обновление | 0 | get или list источников, discovery, частичные ошибки |
| Events, EndpointSlices, метрики, история | Карточка, обновление и сбор метрик | 0 | get объекта, list events и endpointslices, metrics.k8s.io, get nodes/proxy при чтении диска |
| YAML объекта, включая Pod и CRD | Открытие редактора, повторное чтение | 0 | get объекта, discovery для нестандартного типа. Текст YAML с сохранением типов |
| Describe | Запрос вкладки | 1 | get, дополнительные list и события по типу. Печать отчёта kubectl |
| Логи Pod, логи Deployment | Запрос или поток | 0 | get pods/log, get deployments и list pods для выбора |
| Exec, терминал, проброс порта | На команду или сессию | 0 | create pods/exec, pods/portforward, проверка доступа |
| Проверка доступа, ключи Secret и изменение ключа | На проверку или действие | 0 | create selfsubjectaccessreviews, get и update secrets |
| Cordon, uncordon | На подтверждённую операцию, включая группу | 0 | get и patch nodes. До пяти узлов параллельно |
| Dry-run, apply | На проверку и применение отдельно | 1 на вызов | get, update существующего объекта с UID и resourceVersion. Серверный dry-run и kubectl replace без --force |
| Scale | На изменение реплик | 1 | get и update подресурса scale, вывод kubectl scale |
| Restart, redeploy | На подтверждение | 1 | get и patch workload либо delete Pod, поведение rollout |
| Trigger | На запуск Job из CronJob | 1 плюс возможное перечитывание | get cronjobs, create jobs. Проверка имени Job при неизвестном исходе |
| Delete | На объект или группу по namespace | 1 на команду, возможен контрольный get | delete, формат имён и разбор частичного результата |
| Label | На группу узлов с одинаковыми правками | 1 на команду | get, patch nodes, синтаксис удаления и перезаписи меток |
| Drain | При обслуживании узлов | Cordon пачками, затем 1 на узел | patch nodes, list pods, eviction с учётом PDB. Сохранены порядок фаз и обработка ошибок CLI |
| Локальная диагностика kubectl | При проверке установленной версии | 1 | Без прав на кластер, вывод версии CLI |

В режиме CLI каждый отдельный вызов команды запускает процесс, а поток держит его открытым. Действия с группами могут разбиваться по длине команды и результатам проверки прав. Отдельная операция `cordon` из интерфейса проходит через групповой маршрут и при выборе одной строки. Встроенный в `drain` шаг остаётся за kubectl.

## Замеры и решение по Describe

На macOS arm64 запуск `kubectl version --client` v1.36.2 занял 19,48 мс по медиане и 29,61 мс по p95 в 30 измерениях. Это ориентир с инициализацией CLI и печатью версии. На локальном имитаторе для одного Widget после прогрева за 10 пар чтений получили 22,84 мс через системный kubectl и 2,36 мс через Gateway с client-go. Разобранные документы совпали. Сеть реального кластера в эти измерения не входит.

Для повтора сравнения после сборки Gateway на macOS или Linux выполните команду из корня репозитория.

```sh
KUBEDECK_TEST_KUBECTL="$(command -v kubectl)" node --test --test-name-pattern='Go LIST/WATCH' apps/desktop/tests/cluster-helper.integration.test.cjs
```

Describe оставлен на CLI. Простой GET не воспроизводит зависимый от типа отчёт с данными связанных объектов и событиями. Перед заменой нужны эталоны для встроенных типов и CRD, включая ограниченные права на события. Настройка прямого режима не меняет формат отчёта.

## Маршруты и проверки


`C` = `/clusters/{cluster_id}`, `R` = `C/resources/{resource}/{namespace}/{name}`, `P` = `C/pods/{namespace}/{name}`. Каждая пара метода и шаблона пути считается отдельно, включая варианты одного обработчика. В карте 64 операции (60 HTTP и 4 WS). [Реестр поставки](../apps/desktop/src/main/backend/routeOwnership.ts) содержит 60 записей. Ещё четыре маршрута видны в диспетчере и обработчиках: `GET /migration/status` и `GET R/metrics`, `GET R/endpoints`, `GET R/usage-history`.

| Группа | Операции | Существующие проверки |
| --- | --- | --- |
| Приложение и настройки | GET `/health`, `/app/info`, `/config`, `/audit`, `/kubectl/status`, `/migration/status`. PUT `/settings` | [gateway](../apps/desktop/tests/gateway.contract.test.cjs), [node-only-runtime](../apps/desktop/tests/node-only-runtime.contract.test.cjs) |
| Реестр кластеров и kubeconfig | GET `/clusters`, `C/kubeconfig`. POST `/clusters/import`. PUT `/clusters/order`, `C/kubeconfig`. PATCH и DELETE `C` | [gateway](../apps/desktop/tests/gateway.contract.test.cjs), [kubeconfig](../apps/desktop/tests/kubeconfig.contract.test.cjs) |
| Открытие и отключение | POST `/clusters/last/open`, `C/open`, `C/disconnect`. GET `C/namespaces` | [gateway](../apps/desktop/tests/gateway.contract.test.cjs), [cluster-open-dom](../apps/desktop/tests/cluster-open-dom.contract.test.cjs) |
| Списки и кэш | GET `C/resources/{resource}`, `/resource-cache/status`. POST `/resource-cache/clear` | [resource-lists](../apps/desktop/tests/resource-lists.contract.test.cjs), [direct-api](../apps/desktop/tests/direct-api.contract.test.cjs), [request-cancellation](../apps/desktop/tests/request-cancellation.contract.test.cjs) |
| Discovery и события | GET `C/resource-definitions`, `R/events` | [resource-discovery-events](../apps/desktop/tests/resource-discovery-events.contract.test.cjs) |
| Карточки ресурсов | GET `R/yaml`, `R/describe`, `R/metrics`, `R/endpoints`, `R/usage-history`, `R/related`, `P/yaml`, `P/describe`, `C/pod-usage` | [resource-details](../apps/desktop/tests/resource-details.contract.test.cjs), [related-resources](../apps/desktop/tests/related-resources.contract.test.cjs), [usage-history](../apps/desktop/tests/usage-history.contract.test.cjs), [usage-history-dom](../apps/desktop/tests/usage-history-dom.contract.test.cjs) |
| Обзор, проблемы и поиск | GET `C/overview`, `C/problems`, `C/search` | [overview](../apps/desktop/tests/overview.contract.test.cjs), [problems](../apps/desktop/tests/problems.contract.test.cjs), [search](../apps/desktop/tests/search.contract.test.cjs) |
| Watch | GET `/watches/status`. POST `C/watches`, `/watches/stop-all`. DELETE `/watches/{watch_id}`. WS `C/resources/{resource}/watch-events` | [watch](../apps/desktop/tests/watch.contract.test.cjs), [api-watch](../apps/desktop/tests/api-watch.contract.test.cjs) |
| Разовое чтение логов | GET `P/logs`, `C/deployments/{namespace}/{name}/log-targets`, `C/deployments/{namespace}/{name}/logs` | [resource-details](../apps/desktop/tests/resource-details.contract.test.cjs), [deployment-logs](../apps/desktop/tests/deployment-logs.contract.test.cjs) |
| Поток логов Pod | WS `P/logs/stream` | [pod-logs-stream](../apps/desktop/tests/pod-logs-stream.contract.test.cjs), [pod-logs-follow-dom](../apps/desktop/tests/pod-logs-follow-dom.contract.test.cjs) |
| Exec и терминал Pod | POST `P/exec`. WS `P/terminal` | [pod-exec](../apps/desktop/tests/pod-exec.contract.test.cjs), [pod-terminal](../apps/desktop/tests/pod-terminal.contract.test.cjs) |
| SSH | GET и DELETE `/ssh/known-hosts`. WS `C/nodes/{name}/ssh` | [node-ssh](../apps/desktop/tests/node-ssh.contract.test.cjs), [node-ssh-host-keys](../apps/desktop/tests/node-ssh-host-keys.contract.test.cjs) |
| Проброс порта | GET `/port-forwards`. POST `C/port-forwards`. DELETE `/port-forwards/{session_id}` | [port-forward](../apps/desktop/tests/port-forward.contract.test.cjs) |
| Kubernetes Secrets | GET `C/secrets/{namespace}/{name}/keys`. POST `C/secrets/{namespace}/{name}/reveal`, `C/secrets/{namespace}/{name}/copy`, `C/secrets/{namespace}/{name}/update` | [secrets](../apps/desktop/tests/secrets.contract.test.cjs) |
| YAML и действия | POST `C/yaml/dry-run`, `R/action`, `C/resources/{resource}/bulk-action`. PUT `C/yaml/apply` | [yaml](../apps/desktop/tests/yaml.contract.test.cjs), [resource-actions](../apps/desktop/tests/resource-actions.contract.test.cjs), [bulk-actions-dom](../apps/desktop/tests/bulk-actions-dom.contract.test.cjs) |
| LLM | GET `/llm/status`. POST `/llm/test`, `/llm/preview-resource-prompt`, `/llm/analyze-resource` | [llm](../apps/desktop/tests/llm.contract.test.cjs), [llm-tab-dom](../apps/desktop/tests/llm-tab-dom.contract.test.cjs) |
