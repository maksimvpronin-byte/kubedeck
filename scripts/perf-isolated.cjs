// The parent is the test client. Only the Gateway process is profiled.
// Heap snapshots travel over an anonymous pipe and are never saved to disk.
const assert = require("node:assert/strict");
const { fork, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const v8 = require("node:v8");
const { WebSocket } = require("ws");
const { fixture, executable } = require("./perf-cluster.cjs");
const count = 300;
// Test build only. The temporary overlay never changes the shipping binary.
// Only the synthetic loopback server receives traffic from this helper.
async function acceleratedHelper(root) {
  const module = path.resolve(__dirname, "../apps/cluster-go");
  const original = path.join(module, "internal/cluster/client.go");
  const replacement = path.join(root, "client.go");
  const overlay = path.join(root, "overlay.json");
  const binary = path.join(root, path.basename(executable));
  const source = await fs.readFile(original, "utf8");
  const limiter = "flowcontrol.NewTokenBucketRateLimiter(20, 40)";
  assert.equal(source.split(limiter).length, 2, "Review the changed client-go rate limiter before benchmarking");
  await fs.writeFile(replacement, source.replace(limiter, "flowcontrol.NewTokenBucketRateLimiter(2000, 4000)"));
  await fs.writeFile(overlay, JSON.stringify({ Replace: { [original]: replacement } }));
  execFileSync("go", ["build", "-overlay", overlay, "-o", binary, "./cmd/kubedeck-cluster"], { cwd: module, timeout: 120000 });
  return binary;
}
async function apiProcess() {
  const api = fixture(count);
  process.once("disconnect", () => {
    api.server.closeAllConnections();
    api.server.close();
  });
  api.server.listen(0, "127.0.0.1");
  await once(api.server, "listening");
  process.on("message", (m) => {
    if (m === "status") {
      global.gc();
      process.send({ streams: api.streams.size, heap: process.memoryUsage().heapUsed });
    } else if (m === "close") {
      process.disconnect();
    } else api.change(m);
  });
  process.send({ port: api.server.address().port });
}
async function gatewayProcess() {
  const { startGateway } = require("../apps/desktop/dist/main/backend/gateway");
  const { ConfigStore } = require("../apps/desktop/dist/main/backend/config/configStore");
  const { WatchManager } = require("../apps/desktop/dist/main/backend/watch/watchManager");
  const { ClusterHelper } = require("../apps/desktop/dist/main/backend/clusterClient/helper");
  const [{ root, port, token, helperPath }] = await once(process, "message");
  const store = new ConfigStore(root);
  const file = path.join(root, "fixture");
  await fs.writeFile(
    file,
    JSON.stringify({
      kind: "Config",
      apiVersion: "v1",
      "current-context": "local",
      contexts: [{ name: "local", context: { cluster: "local" } }],
      clusters: [{ name: "local", cluster: { server: "http://127.0.0.1:" + port } }],
    }),
  );
  const cluster = store.importCluster(file, "fixture");
  const config = store.load();
  config.settings.directApi = true;
  config.settings.kubectlPath = path.join(root, "absent");
  store.save(config, false);
  let manager, helper;
  const list = WatchManager.prototype.listFromApiWatch,
    start = ClusterHelper.prototype.startObjectWatch;
  WatchManager.prototype.listFromApiWatch = function (...args) {
    manager = this;
    return list.apply(this, args);
  };
  ClusterHelper.prototype.startObjectWatch = function (...args) {
    helper = this;
    return start.apply(this, args);
  };
  const gateway = await startGateway({
    appDataRoot: root,
    appVersion: require("../apps/desktop/package.json").version,
    sessionToken: token,
    log() {},
    clusterBackend: "go",
    clusterHelperPath: helperPath,
    spawnKubectl() {
      assert.fail("Unexpected CLI call");
    },
  });
  process.once("disconnect", () => void gateway.close());
  await gateway.checkClusterHelper(AbortSignal.timeout(15000));
  process.on("message", async (m) => {
    if (m === "close") {
      await gateway.close();
      process.disconnect();
      return;
    }
    await delay(50);
    global.gc();
    await delay(20);
    global.gc();
    const { heapUsed, rss, external } = process.memoryUsage();
    const { code_and_metadata_size: code, bytecode_and_metadata_size: bytecode } = v8.getHeapCodeStatistics();
    const stats = {
      heapUsed,
      rss,
      external,
      code,
      bytecode,
      subscriptions: manager.eventHub.subscriberCount(),
      watches: manager.activeCount(),
      bases: helper.watchBases.size,
      versions: manager.cache.tableRows.size,
      entries: manager.cache.entries.size,
    };
    if (m === "snapshot") {
      const snapshot = v8.getHeapSnapshot();
      stats.snapshotBytes = 0;
      snapshot.on("data", (chunk) => {
        stats.snapshotBytes += chunk.length;
      });
      snapshot.pipe(process.stdout, { end: false });
      await once(snapshot, "end");
      await new Promise((resolve) => process.stdout.write("", resolve));
    }
    process.send(stats);
  });
  process.send({ base: gateway.baseUrl + "/clusters/" + cluster.id });
}
function summarize(buffer) {
  const { snapshot, nodes, strings, edges } = JSON.parse(buffer.toString());
  const types = snapshot.meta.node_types[0],
    fields = snapshot.meta.node_fields;
  const totals = {};
  // V8 stores dependency lists for generated code in WeakArrayList nodes.
  // Count each target once, without exporting any property or string values.
  const dependent = new Set();
  const edgeStep = snapshot.meta.edge_fields.length;
  const internal = snapshot.meta.edge_types[0].indexOf("internal");
  for (let i = 0; i < edges.length; i += edgeStep) {
    if (edges[i] === internal && strings[edges[i + 1]] === "dependent_code") dependent.add(edges[i + 2]);
  }
  const allowed = new Set([
    "Object",
    "Array",
    "Map",
    "Set",
    "WeakMap",
    "WeakRef",
    "AbortSignal",
    "AbortController",
    "Promise",
    "Timeout",
    "Buffer",
    "ClientRequest",
    "IncomingMessage",
    "ServerResponse",
    "Socket",
    "WebSocket",
    "EventTarget",
    "ArrayBuffer",
    "FinalizationRegistry",
    "Error",
    "URL",
    "URLSearchParams",
    "WeakSet",
    "AsyncResource",
    "EventEmitter",
    "Listener",
    "Symbol",
  ]);
  for (let i = 0; i < nodes.length; i += fields.length) {
    const kind = types[nodes[i]],
      name = strings[nodes[i + 1]];
    const key =
      kind === "object" && allowed.has(name) ? kind + "." + name : kind === "hidden" && name === "system / WeakArrayList" ? (dependent.has(i) ? "hidden.dependentCode" : "hidden.WeakArrayList") : kind;
    const row = (totals[key] ??= { count: 0, bytes: 0 });
    row.count++;
    row.bytes += nodes[i + 3];
  }
  return totals;
}
async function receive(child, message) {
  const event = once(child, "message", { signal: AbortSignal.timeout(30000) });
  if (message !== undefined) child.send(message);
  return (await event)[0];
}
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kd-isolate-"));
  const token = randomBytes(32).toString("hex");
  const fast = process.argv.includes("--fast");
  const baseline = process.argv.includes("--baseline-compiler");
  const child = (role) => fork(__filename, [role], { execArgv: ["--expose-gc", ...(baseline && role === "gateway" ? ["--max-opt=1"] : [])], stdio: ["ignore", "pipe", "inherit", "ipc"] });
  const api = child("api");
  const gateway = child("gateway");
  const chunks = [];
  let received = 0;
  gateway.stdout.on("data", (chunk) => {
    received += chunk.length;
    chunks.push(chunk);
  });
  let ws;
  const samples = [];
  const file = "out/gateway-isolated-" + Date.now() + ".json";
  const quick = process.argv.includes("--quick");
  const snapshots = !process.argv.includes("--memory-only");
  const warmup = quick ? 10 : process.argv.includes("--extended") ? 60000 : process.argv.includes("--steady") ? 20000 : 2000,
    updates = quick ? 100 : process.argv.includes("--repeat") ? 30000 : 10000;
  try {
    await fs.mkdir("out", { recursive: true });
    const { port } = await receive(api);
    const helperPath = fast ? await acceleratedHelper(root) : executable;
    const { base } = await receive(gateway, { root, token, port, helperPath });
    async function call(route, post = false) {
      const response = await fetch(base + route, {
        method: post ? "POST" : "GET",
        headers: { "X-KubeDeck-Token": token, "Content-Type": "application/json" },
        body: post ? "{}" : undefined,
        signal: AbortSignal.timeout(15000),
      });
      assert.equal(response.status, 200);
      return response.json();
    }
    async function sample(step, index, snapshot) {
      snapshot = snapshot && snapshots;
      const stats = await receive(gateway, snapshot ? "snapshot" : "memory");
      const mock = await receive(api, "status");
      const expected = step === "closed" ? 0 : 1;
      for (const value of [stats.subscriptions, stats.watches, stats.bases, stats.versions, stats.entries, mock.streams]) assert.equal(value, expected);
      const row = { step, index, ...stats, apiHeap: mock.heap };
      if (snapshot) {
        // IPC and the snapshot pipe can drain in either order.
        while (received < stats.snapshotBytes) await once(gateway.stdout, "data", { signal: AbortSignal.timeout(10000) });
        assert.equal(received, stats.snapshotBytes);
        row.types = summarize(Buffer.concat(chunks.splice(0)));
        received = 0;
      }
      global.gc?.();
      row.clientHeap = process.memoryUsage().heapUsed;
      samples.push(row);
      await fs.writeFile(file, JSON.stringify({ node: process.version, fast, baseline, snapshots, clientGC: Boolean(global.gc), warmup, updates, samples }, null, 2));
      console.log(file, step, index, stats.heapUsed);
    }
    await call("/open", true);
    ws = new WebSocket(base.replace("http:", "ws:") + "/resources/pods/watch-events?namespace=all&token=" + token, { origin: "http://127.0.0.1:5173" });
    ws.on("message", (data) => {
      if (JSON.parse(data).type === "resource.changed") ws.emit("update");
    });
    await once(ws, "open", { signal: AbortSignal.timeout(10000) });
    const route = "/resources/pods?forceRefresh=1&namespace=all&tableRows=1";
    let revision = (await call(route)).revision;
    assert.ok(revision);
    for (let i = -warmup + 1; i <= updates; i++) {
      const notice = once(ws, "update", { signal: AbortSignal.timeout(10000) });
      const sequence = i + warmup - 1;
      const index = sequence % count;
      api.send(index);
      await notice;
      const result = await call(route + "&since=" + revision);
      assert.equal(result.rawCount, count);
      assert.equal(result.baseRevision, revision);
      const changed = result.parts.filter((x) => !Array.isArray(x));
      assert.equal(changed.length, 1);
      assert.equal(changed[0].name, "pod-" + String(index).padStart(3, "0"));
      assert.equal(changed[0].status, Math.floor(sequence / count) % 2 ? "Running" : "Pending");
      revision = result.revision;
      if (i === -Math.floor(warmup / 2)) await sample("prime", i, true);
      if (i >= 0 && i % (quick ? 10 : 1000) === 0) await sample("active", i, i % (quick ? 50 : 5000) === 0);
    }
    const closed = once(ws, "close", { signal: AbortSignal.timeout(10000) });
    ws.close();
    await closed;
    await call("/disconnect", true);
    await sample("closed", updates, true);
  } finally {
    ws?.terminate();
    await Promise.all(
      [gateway, api].map(async (proc) => {
        if (proc.exitCode !== null || proc.signalCode) return;
        const exit = once(proc, "exit");
        const timer = setTimeout(() => proc.kill(), 5000);
        try {
          if (proc.connected) proc.send("close");
          await exit;
        } finally {
          clearTimeout(timer);
        }
      }),
    );
    await fs.rm(root, { recursive: true, force: true });
  }
}
const run = process.argv[2] === "api" ? apiProcess : process.argv[2] === "gateway" ? gatewayProcess : main;
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
  process.disconnect?.();
});
