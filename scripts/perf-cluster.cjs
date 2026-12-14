// Run in a dedicated Node process. Only this process is instrumented.
const assert = require("node:assert/strict");
const { channel } = require("node:diagnostics_channel");
const { once } = require("node:events");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { WebSocket } = require("ws");
const { setTimeout: delay } = require("node:timers/promises");
const { startGateway } = require("../apps/desktop/dist/main/backend/gateway");
const { runtimeOptions } = require("../apps/desktop/dist/main/backend/clusterClient/runtime");
const { ConfigStore } = require("../apps/desktop/dist/main/backend/config/configStore");
const { clearAggregateSourceCache } = require("../apps/desktop/dist/main/backend/cache/aggregateSourceCache");
const normalizers = require("../apps/desktop/dist/main/backend/resources/normalizers");
const version = require("../apps/desktop/package.json").version;
const executable = path.resolve(__dirname, "../apps/desktop/build/cluster-go", process.platform === "win32" ? "kubedeck-cluster.exe" : "kubedeck-cluster");
const watchTiming = process.argv.includes("--watch-timing");
const memoryOnly = process.argv.includes("--memory");
const lifecycleOnly = process.argv.includes("--lifecycle");
const searchOnly = process.argv.includes("--search");
const rowsOnly = process.argv.includes("--rows");
const quick = process.argv.includes("--quick");
const warmups = quick ? 0 : 5,
  runs = quick ? 1 : 30;
const deadline = () => AbortSignal.timeout(10000);
let sample;
let deltaChunks;
const samples = [];
const normalize = normalizers.normalizeResourceItems;
function measureNormalization(resource, items) {
  if (!sample || resource !== "pods") return normalize(resource, items);
  const start = performance.now();
  const rows = normalize(resource, items);
  sample.normalizeMs += performance.now() - start;
  sample.normalized += items.length;
  return rows;
}

// Count decoded HTTP body bytes before JSON parsing. A 'data' listener would
// put the long-lived watch stream into flowing mode before its reader attaches.
function trackHelper({ request }) {
  if (!request.getHeader("authorization")?.startsWith("Bearer ")) return;
  const route = request.path.split("?")[0];
  const podList = searchOnly && route === "/objects" && new URL(request.path, "http://localhost").searchParams.get("resource") === "pods";
  if (sample) sample.helperCalls++;
  request.prependOnceListener("response", (response) => {
    const push = response.push;
    response.push = function (chunk, ...rest) {
      if (sample && chunk) {
        sample.helperBytes += chunk.length;
        if (podList) sample.podBytes += chunk.length;
        if (route === "/watch-snapshot") {
          sample.snapshotBytes += chunk.length;
          deltaChunks?.push(chunk);
        }
      }
      return push.call(this, chunk, ...rest);
    };
  });
}
function fixture(count) {
  let revision = 1;
  const cpu = new Map();
  const streams = new Set();
  const pods = Array.from({ length: count }, (_, i) => ({
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      uid: "uid-" + i,
      name: "pod-" + String(i).padStart(3, "0"),
      namespace: i % 2 ? "blue" : "green",
      resourceVersion: "1",
      creationTimestamp: "2026-01-01T00:00:00Z",
      labels: { app: "fixture" },
    },
    spec: { nodeName: "local", containers: [{ name: "web", image: "fixture:v1", resources: { requests: { cpu: "50m", memory: "32Mi" } } }] },
    status: { phase: "Running", containerStatuses: [{ name: "web", ready: true, restartCount: 0, state: { running: { startedAt: "2026-01-01T00:00:00Z" } } }] },
  }));
  if (searchOnly)
    for (const pod of pods) {
      pod.metadata.annotations = { "example.com/team": "platform" };
      pod.metadata.ownerReferences = [{ kind: "ReplicaSet", name: "frontend", uid: "rs" }];
      pod.metadata.managedFields = [
        { manager: "kubelet", operation: "Update", apiVersion: "v1", fieldsType: "FieldsV1", fieldsV1: { "f:status": { "f:conditions": {}, "f:containerStatuses": {}, "f:phase": {} } } },
      ];
      pod.spec.volumes = [{ name: "settings", configMap: { name: "settings" } }];
      pod.spec.overhead = { cpu: "10m" };
      pod.spec.initContainers = [{ name: "init", image: "init:v1", restartPolicy: "Always", resources: { requests: { cpu: "20m" } } }];
      Object.assign(pod.spec.containers[0], {
        ports: [{ containerPort: 8080, protocol: "TCP", name: "http" }],
        env: [{ name: "MODE", value: "production" }],
        volumeMounts: [{ name: "settings", mountPath: "/etc/settings" }],
        readinessProbe: { httpGet: { path: "/ready", port: 8080 }, periodSeconds: 5 },
        securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true },
      });
    }
  const discovery = {
    "/api": { kind: "APIVersions", apiVersion: "v1", versions: ["v1"] },
    "/apis": { kind: "APIGroupList", apiVersion: "v1", groups: [] },
    "/api/v1": { kind: "APIResourceList", apiVersion: "v1", groupVersion: "v1", resources: [{ name: "pods", kind: "Pod", namespaced: true, verbs: ["list", "watch", "get"] }] },
    "/api/v1/namespaces": { kind: "NamespaceList", apiVersion: "v1", items: ["green", "blue"].map((name) => ({ metadata: { name } })) },
  };
  const unexpected = new Set();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const route = url.pathname;
    if (sample) sample.apiCalls++;
    res.setHeader("Content-Type", "application/json");
    const send = (value) => res.end(JSON.stringify(value));
    if (Object.hasOwn(discovery, route)) return send(discovery[route]);
    if (route === "/readyz") return res.end("ok");
    if (route === "/api/v1/resourcequotas") return send({ apiVersion: "v1", kind: "ResourceQuotaList", items: [] });
    if (
      [
        "/api/v1/services",
        "/api/v1/configmaps",
        "/api/v1/secrets",
        "/apis/networking.k8s.io/v1/ingresses",
        "/api/v1/events",
        "/api/v1/nodes",
        "/api/v1/persistentvolumeclaims",
        "/apis/apps/v1/deployments",
        "/apis/apps/v1/daemonsets",
        "/apis/apps/v1/statefulsets",
        "/apis/batch/v1/jobs",
        "/apis/metrics.k8s.io/v1beta1/nodes",
      ].includes(route)
    )
      return send({ apiVersion: "v1", kind: "List", items: [] });
    const match = route.match(/^\/(api\/v1|apis\/metrics.k8s.io\/v1beta1)\/(?:namespaces\/(blue|green)\/)?pods$/);
    if (!match || req.method !== "GET") {
      unexpected.add(route);
      res.writeHead(404).end();
      return;
    }
    const namespace = match[2];
    const items = namespace ? pods.filter((p) => p.metadata.namespace === namespace) : pods;
    if (match[1] !== "api/v1") {
      if (sample) sample.metricsCalls++;
      return send({
        kind: "PodMetricsList",
        apiVersion: "metrics.k8s.io/v1beta1",
        items: items.map(({ metadata: { name, namespace } }) => ({
          metadata: { name, namespace },
          timestamp: "2026-01-01T00:00:00Z",
          window: "15s",
          containers: [{ name: "web", usage: { cpu: cpu.get(name) ?? "10m", memory: "16Mi" } }],
        })),
      });
    }
    if (url.searchParams.get("watch") === "true") {
      if (sample) sample.watchStarts++;
      const stream = { namespace, res };
      streams.add(stream);
      res.once("close", () => streams.delete(stream));
      res.flushHeaders();
      return;
    }
    if (sample) sample.lists++;
    send({ kind: "PodList", apiVersion: "v1", metadata: { resourceVersion: String(revision) }, items });
  });
  return {
    server,
    pods,
    cpu,
    streams,
    unexpected,
    change(i) {
      const pod = pods[i];
      pod.status.phase = pod.status.phase === "Running" ? "Pending" : "Running";
      pod.status.containerStatuses[0].ready = pod.status.phase === "Running";
      pod.metadata.resourceVersion = String(++revision);
      const frame = JSON.stringify({ type: "MODIFIED", object: pod }) + "\n";
      for (const stream of streams) if (!stream.namespace || stream.namespace === pod.metadata.namespace) stream.res.write(frame);
    },
  };
}
async function waitUntil(check, label) {
  const signal = deadline();
  while (!check()) {
    assert(!signal.aborted, "Timeout: " + label);
    await delay(2);
  }
}
async function trial(size, index) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kd-perf-"));
  const api = fixture(size);
  const servers = [api];
  const sockets = new Set();
  let gateway;
  async function measure(step, fn) {
    sample = {
      size,
      index,
      step,
      apiCalls: 0,
      lists: 0,
      watchStarts: 0,
      metricsCalls: 0,
      helperCalls: 0,
      helperBytes: 0,
      podBytes: 0,
      snapshotBytes: 0,
      tableBytes: 0,
      panelBytes: 0,
      eventBytes: 0,
      normalized: 0,
      normalizeMs: 0,
    };
    const cpu = process.cpuUsage();
    const start = performance.now();
    try {
      const result = await fn();
      if (searchOnly || rowsOnly) {
        const used = process.cpuUsage(cpu);
        sample.nodeCpuMs = (used.user + used.system) / 1000;
      }
      sample.ms = (sample.receivedAt ?? performance.now()) - start;
      delete sample.receivedAt;
      sample.activeWatches = api.streams.size;
      if (index >= 0 || rowsOnly) samples.push(sample);
      return result;
    } finally {
      sample = undefined;
    }
  }
  try {
    const store = new ConfigStore(root);
    async function register(api, i) {
      api.server.listen(0, "127.0.0.1");
      await once(api.server, "listening");
      const file = path.join(root, "config" + i);
      await fs.writeFile(
        file,
        JSON.stringify({
          kind: "Config",
          apiVersion: "v1",
          "current-context": "local",
          contexts: [{ name: "local", context: { cluster: "local" } }],
          clusters: [{ name: "local", cluster: { server: "http://127.0.0.1:" + api.server.address().port } }],
        }),
      );
      return store.importCluster(file, "fixture-" + i);
    }
    const cluster = await register(api, 0);
    const ids = [cluster.id];
    if (memoryOnly) {
      for (let i = 1; i < 10; i++) {
        const next = fixture(size);
        servers.push(next);
        ids.push((await register(next, i)).id);
      }
      if (process.argv.includes("--large"))
        for (const server of servers)
          for (const pod of server.pods) {
            pod.metadata.annotations = { "example.com/sample": "x".repeat(8192) };
            pod.status.message = "m".repeat(2048);
          }
    }
    const config = store.load();
    config.settings.directApi = true;
    config.settings.kubectlPath = path.join(root, "no-kubectl");
    store.save(config, false);
    const token = randomBytes(32).toString("hex");
    let pid;
    gateway = await startGateway({
      spawnClusterHelper(executable) {
        const child = require("node:child_process").spawn(executable, [], { stdio: "pipe", windowsHide: true });
        pid = child.pid;
        return child;
      },
      appDataRoot: root,
      appVersion: version,
      sessionToken: token,
      log() {},
      clusterHelperPath: executable,
      ...runtimeOptions("go"),
      spawnKubectl() {
        assert.fail("Unexpected CLI call");
      },
    });
    const endpoint = (index) => gateway.baseUrl + "/clusters/" + ids[index];
    async function call(route, body, index = 0) {
      if (watchTiming && sample) sample.gatewayCalls = (sample.gatewayCalls ?? 0) + 1;
      const res = await fetch(endpoint(index) + route, {
        method: body ? "POST" : "GET",
        headers: { "X-KubeDeck-Token": token, "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
        signal: deadline(),
      });
      const data = await res.arrayBuffer();
      assert.equal(res.status, 200, route + " HTTP " + res.status);
      if (route.startsWith("/resources/")) {
        sample.receivedAt = performance.now();
        sample.tableBytes += data.byteLength;
      } else if (route === "/overview" || route === "/problems" || route.startsWith("/search?")) sample.panelBytes += data.byteLength;
      return JSON.parse(Buffer.from(data).toString());
    }
    const { applyTableParts } = require("../apps/desktop/dist/shared/tableRows");
    let baseRows;
    async function table(namespace = "all") {
      const control = sample.step.startsWith("control");
      const update = sample.step === "single" || sample.step === "burst";
      const query = control ? "" : "&tableRows=1" + (update ? "&since=" + baseRows.revision : "");
      const payload = await call("/resources/pods?forceRefresh=1&namespace=" + namespace + query);
      const items = update ? applyTableParts(baseRows, payload) : payload.items;
      if (update) {
        assert.ok(items);
        assert.equal(payload.parts.filter((part) => !Array.isArray(part)).length, sample.step === "single" ? 1 : 2);
      }
      if (!control) baseRows = { scope: payload.scope, revision: payload.revision, items };
      const expected = api.pods.filter((p) => namespace === "all" || p.metadata.namespace === namespace);
      assert.equal(items.length, expected.length);
      const rows = new Map(items.map((item) => [item.name, item]));
      for (const p of expected) {
        const row = rows.get(p.metadata.name);
        assert.equal(row?.namespace, p.metadata.namespace);
        assert.equal(row.status, p.status.phase);
      }
      return items;
    }
    async function tab(index = 0) {
      const ws = new WebSocket(endpoint(index).replace("http:", "ws:") + "/resources/pods/watch-events?namespace=all&token=" + token, { origin: "http://127.0.0.1:5173" });
      sockets.add(ws);
      ws.on("message", (frame) => {
        const notice = JSON.parse(frame.toString());
        if (notice.type === "resource.changed") {
          if (sample) sample.eventBytes += frame.length;
          ws.emit("change", notice.name);
        }
      });
      await once(ws, "open", { signal: deadline() });
      return ws;
    }
    await measure("helper", () => gateway.checkClusterHelper(deadline()));
    await measure("open", () => call("/open", {}));
    if (watchTiming) return await require("./perf-watch-timing.cjs")({ tab, api, call, measure, waitUntil, sockets, current: () => sample });
    if (memoryOnly) {
      await measure("memory", () => require("./perf-memory.cjs").memory({ servers, tab, call, waitUntil, pid }));
      return;
    }
    if (lifecycleOnly) {
      await measure("lifecycle", () => require("./perf-lifecycle.cjs").lifecycle({ tab, call, sockets, api, waitUntil, pid }));
      return;
    }
    if (searchOnly) {
      const { ClusterHelper } = require("../apps/desktop/dist/main/backend/clusterClient/helper");
      const original = ClusterHelper.prototype.openClusterRequest;
      // The related panel reads the unprojected LIST with the same byte limit.
      const compare = async (route, step) => {
        const results = {};
        for (const mode of index % 2 ? ["search", "full"] : ["full", "search"]) {
          ClusterHelper.prototype.openClusterRequest = function (...args) {
            if (mode === "full" && args[2] === "/objects" && args[3].get("panel") === "search" && args[3].get("resource") === "pods") args[3].set("panel", "related");
            return original.apply(this, args);
          };
          try {
            const { items, errors, summary } = await measure(step + mode, () => call(route));
            assert.deepEqual(errors, []);
            assert.equal(items.length, step === "name-" ? 10 : 5);
            assert.equal(summary.sources.pods, step === "name-" ? size : size / 2);
            if (step === "fields-") assert.ok(items.every((item) => item.namespace === "green" && item.matchedFields.includes("annotations") && item.matchedFields.includes("status")));
            delete summary.generatedAt;
            results[mode] = { items, summary };
          } finally {
            ClusterHelper.prototype.openClusterRequest = original;
          }
        }
        assert.deepEqual(results.search, results.full);
      };
      await compare("/search?q=pod-0&limit=10", "name-");
      // Let the shared 20 QPS limiter replenish before the second pair.
      await delay(350);
      await compare("/search?q=platform%20running&namespace=!blue&limit=5", "fields-");
      assert.deepEqual([...api.unexpected], []);
      return;
    }
    const first = await tab();
    const startWatch = () => call("/watches", { resource: "pods", namespace: "all" });
    if (rowsOnly) return await require("./perf-rows.cjs").run({ api, call, first, tab, startWatch, measure, waitUntil, pid, warmups, runs, normalize, samples });
    const [watch] = await measure("first", () => Promise.all([startWatch(), table()]));
    await waitUntil(() => api.streams.size > 0, "Pod watch");
    assert.equal(api.streams.size, 1);
    let current = first;
    if (size === 30) {
      await measure("namespace", () => table("blue"));
      await measure("return", () => table());
      current = await tab();
      const other = await measure("secondTab", () => Promise.all([startWatch(), table()]));
      assert.equal(other[0].id, watch.id);
      const closed = once(first, "close", { signal: deadline() });
      first.close();
      await closed;
      sockets.delete(first);
    }
    async function update(count) {
      const sent = performance.now();
      const names = [];
      const notices = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Missing watch events: " + names.length + "/" + count)), 10000);
        function changed(name) {
          names.push(name);
          if (names.length === count) {
            clearTimeout(timer);
            current.off("change", changed);
            resolve();
          }
        }
        current.on("change", changed);
      });
      for (let i = 0; i < count; i++) api.change(i % 3);
      await notices;
      sample.noticeMs = performance.now() - sent;
      deltaChunks = [];
      const items = await table();
      const delta = JSON.parse(Buffer.concat(deltaChunks).toString());
      deltaChunks = undefined;
      assert.ok(delta.baseRevision);
      assert.equal(delta.items.length, Math.min(3, count));
      assert.equal(sample.lists, 0);
      assert.deepEqual(
        names,
        Array.from({ length: count }, (_, i) => api.pods[i % 3].metadata.name),
      );
      return items;
    }
    for (const n of size === 30 ? [1] : [1, 20]) {
      const changed = await measure(n === 1 ? "single" : "burst", () => update(n));
      if (quick) {
        // Compare all rendered fields with a full snapshot outside the timed run.
        const { ClusterHelper } = require("../apps/desktop/dist/main/backend/clusterClient/helper");
        const original = ClusterHelper.prototype.openClusterRequest;
        ClusterHelper.prototype.openClusterRequest = function (...args) {
          if (args[2] === "/watch-snapshot") args[3].delete("since");
          return original.apply(this, args);
        };
        try {
          const full = await measure("control" + n, () => table());
          assert.deepEqual(changed, full);
        } finally {
          ClusterHelper.prototype.openClusterRequest = original;
        }
      }
    }
    const overview = await measure("overview", () => call("/overview"));
    const problems = await measure("problems", () => call("/problems"));
    assert.deepEqual(overview.errors, []);
    assert.deepEqual(problems.errors, []);
    assert.equal(overview.summary.podsTotal, size);
    assert.equal(overview.summary.podsReady, api.pods.filter((p) => p.status.phase === "Running").length);
    assert.equal(problems.summary.sources.pods, size);
    const search = await measure("watchSearch", () => call("/search?q=pod-0&namespace=!blue&limit=5"));
    assert.deepEqual(search.errors, []);
    assert.equal(search.summary.sources.pods, size / 2);
    assert.equal(search.items.length, 5);
    assert.ok(search.items.every((item) => item.namespace === "green"));
    clearAggregateSourceCache(cluster.id);
    const [parallelOverview, parallelProblems] = await measure("parallelPanels", () => Promise.all([call("/overview"), call("/problems")]));
    assert.deepEqual(parallelOverview.errors, []);
    assert.deepEqual(parallelProblems.errors, []);
    assert.deepEqual(parallelOverview.summary, overview.summary);
    assert.deepEqual(parallelProblems.items, problems.items);
    assert.deepEqual([...api.unexpected], []);
  } finally {
    for (const ws of sockets) ws.terminate();
    try {
      await gateway?.close();
      await waitUntil(() => servers.every((server) => !server.streams.size), "watch shutdown");
    } finally {
      for (const server of servers) {
        server.server.closeAllConnections();
        server.server.close();
      }
      await fs.rm(root, { recursive: true, force: true });
    }
  }
}
function quantile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(3));
}

async function report() {
  const generatedAt = new Date().toISOString();
  const environment = { version, node: process.version, go: execFileSync("go", ["version"], { encoding: "utf8" }).trim(), os: os.platform(), arch: os.arch(), release: os.release() };
  const summary = [];
  for (const key of new Set(samples.map((s) => s.size + "/" + s.step))) {
    const group = samples.filter((s) => s.size + "/" + s.step === key);
    assert.equal(group.length, runs);
    const { size, step } = group[0];
    const row = { size, step };
    for (const metric of Object.keys(group[0])) {
      if (["size", "step", "index"].includes(metric)) continue;
      const values = group.map((s) => s[metric]);
      row[metric] = { median: quantile(values, 0.5), p95: quantile(values, 0.95), min: quantile(values, 1 / values.length), max: quantile(values, 1) };
    }
    if (step === "single" || step === "burst") {
      assert(row.eventBytes.min > 0 && row.helperBytes.min > 0 && row.tableBytes.min > 0, "Missing transport measurements");
      if (size === 300) assert(row.snapshotBytes.max < 143223 * 0.2);
      assert(row.normalized.min > 0, "Missing normalization measurement");
    }
    if (["overview", "problems", "watchSearch", "parallelPanels"].includes(step)) {
      assert.equal(row.lists.max, 0, "Panel issued another Pod LIST");
      assert.equal(row.activeWatches.min, 1);
      assert.equal(row.watchStarts.max, 0);
    }
    summary.push(row);
  }
  if (searchOnly) {
    for (const row of summary.filter((r) => r.step.endsWith("-search"))) {
      const full = summary.find((r) => r.size === row.size && r.step === row.step.replace("-search", "-full"));
      assert(row.podBytes.median > 0 && row.podBytes.median < full.podBytes.median);
    }
    console.table(
      summary
        .filter((r) => r.nodeCpuMs && r.step.includes("-"))
        .map((r) => ({ pods: r.size, mode: r.step, bytes: r.podBytes.median, http: r.panelBytes.median, cpu: r.nodeCpuMs.median, p50: r.ms.median, p95: r.ms.p95 })),
    );
  }
  const dir = path.resolve(__dirname, "../out/perf-cluster");
  await fs.mkdir(dir, { recursive: true });
  const base = path.join(dir, generatedAt.replace(/[:.]/g, "-") + (searchOnly ? "-search" : "") + (quick ? "-quick" : ""));
  const lines = [
    "# KubeDeck " + version + (searchOnly ? " · Поиск Pod" : " · Pod LIST/WATCH"),
    "",
    [generatedAt, environment.os, environment.release, environment.arch, "Node " + environment.node, environment.go].join(" · "),
    "",
    "Прогревов на набор — " +
      warmups +
      ". Измерений — " +
      runs +
      ". В каждом цикле новый Gateway и Go-процесс. Время в мс. Размеры тел сообщений в байтах без заголовков. Счётчики и размеры приведены по медиане.",
    "",
    ...(searchOnly
      ? [
          "| Pod | Шаг | p50 | p95 | CPU Node, мс | Pod из Go, байт | Всего из Go, байт | HTTP, байт |",
          "|---:|---|---:|---:|---:|---:|---:|---:|",
          ...summary
            .filter((r) => r.step.includes("-"))
            .map((r) => "| " + [r.size, r.step, r.ms.median, r.ms.p95, r.nodeCpuMs.median, r.podBytes.median, r.helperBytes.median, r.panelBytes.median].join(" | ") + " |"),
          "",
          "Пары full и search сравнивают полный LIST и выборку полей. Порядок чередуется. CPU Node включает Gateway, клиент и имитатор API. Go выполняется в отдельном процессе.",
        ]
      : [
          "| Pod | Шаг | p50 | p95 | До события | API | LIST | WATCH старт | WATCH активны | Метрики API | Вызовы Go | Go → Gateway | Из них снимок | HTTP таблица | HTTP панели | WS события | Строк обработано | Нормализация |",
          "|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
          ...summary.map(
            (r) =>
              "| " +
              [
                r.size,
                r.step,
                r.ms.median,
                r.ms.p95,
                r.noticeMs?.median ?? "—",
                ...[
                  "apiCalls",
                  "lists",
                  "watchStarts",
                  "activeWatches",
                  "metricsCalls",
                  "helperCalls",
                  "helperBytes",
                  "snapshotBytes",
                  "tableBytes",
                  "panelBytes",
                  "eventBytes",
                  "normalized",
                  "normalizeMs",
                ].map((k) => r[k].median),
              ].join(" | ") +
              " |",
          ),
          "",
          "Для single и burst время отсчитывается от отправки изменений до получения тела таблицы. Клиент запрашивает таблицу один раз после последнего уведомления. Отрисовка Electron и задержка группировки событий в UI не входят в замер. Системные запросы во время шага входят в счётчик API.",
          "",
          "Для overview, problems, watchSearch и parallelPanels время включает разбор ответа в тестовом клиенте. Перед parallelPanels очищается кэш панелей, Watch таблицы остаётся активным. Столбец LIST учитывает только списки Pod.",
          "",
        ]),
    "Полные результаты и отдельные измерения в соседнем JSON.",
  ];
  await fs.writeFile(base + ".json", JSON.stringify({ generatedAt, environment, warmups, runs, summary, samples }, null, 2) + "\n");
  await fs.writeFile(base + ".md", lines.join("\n") + "\n");
  console.log(lines.join("\n"), "\n", base + ".md");
}

async function main() {
  const requests = channel("http.client.request.start");
  requests.subscribe(trackHelper);
  normalizers.normalizeResourceItems = measureNormalization;
  try {
    if (rowsOnly) {
      const bench = require("./perf-rows.cjs");
      bench.instrument(() => sample);
      for (const size of process.argv.includes("--large") ? [3000] : [30, 300, 3000, 10000, 10001]) await trial(size, 0);
      return await bench.report(samples, warmups, runs);
    }
    if (watchTiming || memoryOnly || lifecycleOnly) return await trial(300, -1);
    for (const size of [30, 300]) {
      for (let i = -warmups; i < runs; i++) await trial(size, i);
      console.log(size, "Pods OK");
    }
  } finally {
    requests.unsubscribe(trackHelper);
    normalizers.normalizeResourceItems = normalize;
  }
  await report();
}
module.exports = { fixture, executable };
if (require.main === module)
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
