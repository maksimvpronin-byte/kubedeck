const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const { EventEmitter, once } = require("node:events");
const { createInterface } = require("node:readline");
const fs = require("node:fs/promises");
const { createServer } = require("node:http");
const { createConnection } = require("node:net");
const { PassThrough } = require("node:stream");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");
const { ConfigStore } = require("../dist/main/backend/config/configStore");
const { WebSocket } = require("ws");
const { startGateway } = require("../dist/main/backend/gateway");

const { runtimeOptions } = require("../dist/main/backend/clusterClient/runtime");

test("one startup choice covers every cluster operation and never silently falls back", async (t) => {
  const appDataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "kubedeck-backend-"));
  t.after(() => fs.rm(appDataRoot, { recursive: true, force: true }));
  const options = { appDataRoot, sessionToken: "test", appVersion: "test", log() {} };
  await assert.rejects(startGateway({ ...options, ...runtimeOptions(undefined) }), /Missing Go cluster runtime path/);
  for (const selection of [undefined, "auto", "go", "node"]) {
    const gateway = await startGateway({ ...options, ...runtimeOptions(selection), clusterHelperPath: path.join(appDataRoot, "missing") });
    try {
      const runtime = await migrationRuntime(gateway);
      const expected = selection === "node" ? "node" : "go";
      assert.equal(runtime.defaultExecutor, expected);
      assert.equal(runtime.podLogsFollow, expected);
      if (expected === "go") {
        assert.ok(runtime.operations.length);
        assert.ok(runtime.operations.every((row) => row.executor === "go"));
        for (const operation of ["forward", "terminal", "writes", "secrets", "podExec", "watches", "namespaces"]) assert.equal(runtime[operation], "go");
      } else assert.equal(runtime.operations, undefined);
    } finally {
      await gateway.close();
    }
  }
});

function namespaceFixture() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.kill = () => true;
  queueMicrotask(() => {
    child.stdout.end('{"items":[]}');
    child.stderr.end();
    child.emit("close", 0);
  });
  return child;
}

async function buildHelper(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "kubedeck-helper-test-"));
  const executable = path.join(temp, process.platform === "win32" ? "kubedeck-cluster.exe" : "kubedeck-cluster");
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  execFileSync("go", ["build", "-o", executable, "./cmd/kubedeck-cluster"], {
    cwd: path.join(__dirname, "../../cluster-go"),
    timeout: 90_000,
  });
  return { temp, executable };
}

async function buildKubectlFixture(temp) {
  const source = path.join(temp, "kubectl.go");
  const executable = path.join(temp, process.platform === "win32" ? "fixture-kubectl.exe" : "fixture-kubectl");
  await fs.writeFile(
    source,
    String.raw`
package main
import (
  "fmt"
  "os"
  "slices"
  "strings"
)
func main() {
  args := os.Args[1:]
  if len(args) < 7 || args[0] != "--kubeconfig" || args[2] != "--request-timeout=25s" || !slices.Contains(args, "--") {
    fmt.Fprintln(os.Stderr, "unexpected invocation")
    os.Exit(1)
  }
  profile, err := os.ReadFile(args[1])
  if err != nil || !strings.Contains(string(profile), "fixture") { os.Exit(2) }
  if args[len(args)-1] == "denied" {
    fmt.Fprintln(os.Stderr, "Error from server (Forbidden)")
    fmt.Fprintln(os.Stderr, "token: fixture-private-stderr")
    os.Exit(1)
  }
  switch args[3] {
  case "get":
    fmt.Print("apiVersion: example.com/v1\nkind: Widget\nspec:\n  number: 0\n  text: \"0\"\n  note: |\n    first\n    second\n")
  case "describe":
    fmt.Printf("Name: %s\n", args[len(args)-1])
  default:
    os.Exit(3)
  }
}
`,
  );
  execFileSync("go", ["build", "-o", executable, source], { cwd: temp, timeout: 90_000 });
  return executable;
}

async function migrationRuntime(gateway) {
  const response = await fetch(`${gateway.baseUrl}/migration/status`, { headers: { "X-KubeDeck-Token": "test" } });
  assert.equal(response.status, 200);
  return (await response.json()).clusterRuntime;
}

test("Gateway streams bytes from the real Go helper and cancels open reads", { timeout: 120_000 }, async (t) => {
  const { temp, executable } = await buildHelper(t);
  const children = [];
  const gateway = await startGateway({
    appDataRoot: temp,
    appVersion: "test",
    clusterHelperPath: executable,
    spawnClusterHelper: (binary) => {
      const child = spawn(binary, [], { stdio: "pipe", windowsHide: true });
      children.push(child);
      return child;
    },
    sessionToken: "test",
    log() {},
  });

  try {
    assert.deepEqual(await migrationRuntime(gateway), { schemaVersion: 1, defaultExecutor: "node", podLogsFollow: "node", helper: { state: "idle" } });
    assert.equal(children.length, 0, "reading diagnostics must not launch Go");
    let output = "";
    const decoder = new TextDecoder("utf-8", { fatal: true });
    for await (const chunk of gateway.streamClusterHelperProbe("finite")) {
      output += decoder.decode(chunk, { stream: true });
    }
    assert.equal(output + decoder.decode(), "first\npart €\nlast");
    assert.deepEqual((await migrationRuntime(gateway)).helper, {
      state: "ready",
      version: "dev",
      protocolVersion: 1,
      capabilities: [
        "Health",
        "StreamProbe",
        "RegisterCluster",
        "ListNamespaces",
        "FollowPodLogs",
        "DiscoverResources",
        "ListObjects",
        "WatchObjects",
        "ObjectDetails",
        "KubectlDetail",
        "ReadMetrics",
        "PanelObjects",
        "GetPodLogs",
        "DeploymentLogTargets",
        "CanI",
        "PodExec",
        "PodTerminal",
        "PortForward",
        "Secret",
        "Write",
        "BulkPlan",
        "CliRead",
        "NodeScheduling",
      ],
    });

    const bulk = gateway.streamClusterHelperProbe("bulk")[Symbol.asyncIterator]();
    const first = await bulk.next();
    assert.equal(first.done, false);
    await delay(100);
    await gateway.checkClusterHelper();
    let bytes = first.value.length;
    for (let next = await bulk.next(); !next.done; next = await bulk.next()) {
      bytes += next.value.length;
    }
    assert.equal(bytes, 8 * 1024 * 1024);

    const beforeFirst = new AbortController();
    const waiting = gateway.streamClusterHelperProbe("before-first", beforeFirst.signal).next();
    const rejected = assert.rejects(waiting, { name: "AbortError" });
    await delay(50);
    beforeFirst.abort();
    await rejected;

    const duringRead = new AbortController();
    const reader = gateway.streamClusterHelperProbe("idle", duringRead.signal)[Symbol.asyncIterator]();
    assert.equal((await reader.next()).done, false);
    const interrupted = assert.rejects(reader.next(), { name: "AbortError" });
    duringRead.abort();
    await interrupted;

    const crashReader = gateway.streamClusterHelperProbe("idle")[Symbol.asyncIterator]();
    assert.equal((await crashReader.next()).done, false);
    assert.equal(children.length, 1);
    const childExited = once(children[0], "close");
    const brokenRead = assert.rejects(crashReader.next(), { code: "ECONNRESET" });
    assert.ok(children[0].kill("SIGKILL"));
    await childExited;
    await brokenRead;
    assert.deepEqual((await migrationRuntime(gateway)).helper, { state: "failed" });

    await gateway.checkClusterHelper();
    assert.equal(children.length, 2);
    const closingReader = gateway.streamClusterHelperProbe("idle")[Symbol.asyncIterator]();
    assert.equal((await closingReader.next()).done, false);
    const closedRead = assert.rejects(closingReader.next(), { name: "AbortError" });
    await gateway.close();
    await closedRead;
  } finally {
    await gateway.close();
  }
});

test("migration diagnostics distinguish an absent binary from a failed launch", async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "kubedeck-helper-test-"));
  const gateway = await startGateway({
    appDataRoot: temp,
    appVersion: "test",
    clusterHelperPath: path.join(temp, "missing-helper"),
    sessionToken: "test",
    log() {},
  });
  t.after(async () => {
    await gateway.close();
    await fs.rm(temp, { recursive: true, force: true });
  });
  assert.deepEqual((await migrationRuntime(gateway)).helper, { state: "unavailable" });
  await assert.rejects(gateway.checkClusterHelper(), /Unable to start Go helper/);
  assert.deepEqual((await migrationRuntime(gateway)).helper, { state: "failed" });
});

test("Go helper closes an active stream and releases its port when its parent is killed", { timeout: 120_000 }, async (t) => {
  const { executable } = await buildHelper(t);
  const token = "ab".repeat(32);
  const parent = spawn(
    process.execPath,
    [
      "-e",
      String.raw`
    const { spawn } = require("node:child_process");
    const { createInterface } = require("node:readline");
    const child = spawn(process.argv[1]);
    createInterface({ input: child.stdout }).once("line", (line) => {
      process.stdout.write(JSON.stringify({ pid: child.pid, ...JSON.parse(line) }) + "\n");
    });
    child.stdin.write(process.argv[2] + "\n");
  `,
      executable,
      token,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const exited = once(parent, "close");
  const stdout = createInterface({ input: parent.stdout });
  let helperPid;
  try {
    const [line] = await Promise.race([
      once(stdout, "line", { signal: AbortSignal.timeout(3000) }),
      exited.then(() => {
        throw new Error("Helper parent exited before reporting its port");
      }),
    ]);
    const { pid, port } = JSON.parse(line);
    helperPid = pid;
    const url = `http://127.0.0.1:${port}`;
    const stream = await fetch(`${url}/stream-probe?mode=idle`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(4500),
    });
    assert.equal(stream.status, 200);
    const reader = stream.body.getReader();
    assert.equal((await reader.read()).done, false);
    assert.ok(parent.kill("SIGKILL"));
    await exited;

    try {
      assert.equal((await reader.read()).done, true);
    } catch (error) {
      // Windows can reset the socket when SIGKILL tears down the parent.
      // Only accept a transport close after the successful first read and kill.
      if (process.platform !== "win32" || error.message !== "terminated" || !["UND_ERR_SOCKET", "ECONNRESET"].includes(error.cause?.code)) throw error;
    }
    if (process.platform === "win32") {
      const deadline = Date.now() + 5000;
      while (true) {
        try {
          process.kill(helperPid, 0);
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
          break;
        }
        assert.ok(Date.now() < deadline, "Go helper survived parent exit");
        await delay(50);
      }
    }
    // Probe a new connection, not a pooled socket from the completed stream.
    // The stream can finish just before Shutdown closes the listener.
    const deadline = Date.now() + 5000;
    for (;;) {
      const probe = createConnection({ host: "127.0.0.1", port, signal: AbortSignal.timeout(5000) });
      try {
        await once(probe, "connect");
      } catch (error) {
        if (error.code === "ECONNREFUSED") break;
        throw error;
      } finally {
        probe.destroy();
      }
      assert.ok(Date.now() < deadline, "Go helper still accepts connections after parent exit");
      await delay(50);
    }
    helperPid = undefined;
  } finally {
    stdout.close();
    if (parent.exitCode === null && parent.signalCode === null) parent.kill();
    await exited;
    // In case of an assertion failure, do not leave a helper alive.
    if (helperPid !== undefined) {
      try {
        process.kill(helperPid, "SIGKILL");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
  }
});

test("Gateway releases Go requests on disconnect and on a successful kubeconfig replacement", { timeout: 120_000 }, async (t) => {
  const { executable, temp } = await buildHelper(t);
  const apiEvents = new EventEmitter();
  const api = createServer((request, response) => {
    if (request.url === "/other/api/v1/namespaces") {
      apiEvents.emit("other", response);
      return;
    }
    if (request.url === "/old/api/v1/namespaces") {
      const canceled = once(response, "close");
      apiEvents.emit("request", response, canceled);
      return;
    }
    assert.equal(request.url, "/new/api/v1/namespaces");
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ kind: "NamespaceList", apiVersion: "v1", items: [{ metadata: { name: "replacement" } }] }));
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  t.after(() => {
    api.closeAllConnections();
    return new Promise((resolve) => api.close(resolve));
  });
  const address = `http://127.0.0.1:${api.address().port}`;
  function config(prefix) {
    return JSON.stringify({
      apiVersion: "v1",
      kind: "Config",
      "current-context": "fixture",
      contexts: [{ name: "fixture", context: { cluster: "fixture" } }],
      clusters: [{ name: "fixture", cluster: { server: `${address}/${prefix}` } }],
    });
  }

  const appDataRoot = path.join(temp, "profile");
  const source = path.join(temp, "kubeconfig");
  await fs.writeFile(source, config("old"));
  const store = new ConfigStore(appDataRoot);
  const cluster = store.importCluster(source, "fixture");
  const otherSource = path.join(temp, "other.yaml");
  await fs.writeFile(otherSource, config("other"));
  const other = store.importCluster(otherSource, "other");
  const gateway = await startGateway({
    appDataRoot,
    appVersion: "test",
    clusterHelperPath: executable,
    sessionToken: "test",
    log() {},
    spawnKubectl: namespaceFixture,
  });
  function call(method, route, body, clusterId = cluster.id) {
    return fetch(`${gateway.baseUrl}/clusters/${clusterId}/${route}`, {
      method,
      headers: { "X-KubeDeck-Token": "test", "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  try {
    await assert.rejects(gateway.listGoNamespaces(cluster.id), /disconnected/);
    assert.equal((await call("POST", "open", undefined, other.id)).status, 200);
    for (const action of ["disconnect", "kubeconfig"]) {
      assert.equal((await call("POST", "open")).status, 200);
      // Keep another cluster's read in flight across the entire teardown.
      const otherRequested = once(apiEvents, "other", { signal: AbortSignal.timeout(6000) });
      const otherRead = gateway.listGoNamespaces(other.id).catch((error) => error);
      const [otherResponse] = await otherRequested;
      const requested = once(apiEvents, "request", { signal: AbortSignal.timeout(6000) });
      const canceledRead = assert.rejects(gateway.listGoNamespaces(cluster.id), { name: "AbortError" });
      const [upstreamResponse, closedByGo] = await requested;
      if (action === "kubeconfig") {
        const invalid = await call("PUT", "kubeconfig", { content: config("new"), confirmation: { typedName: "wrong-name" } });
        assert.equal(invalid.status, 422);
        assert.equal(upstreamResponse.destroyed, false, "refusing an edit must preserve the active Go request");
        const { revision } = await (await call("GET", "kubeconfig")).json();
        const saved = await call("PUT", "kubeconfig", { revision, content: config("new"), confirmation: { typedName: "fixture" } });
        assert.equal(saved.status, 200);
      } else {
        assert.equal((await call("POST", "disconnect")).status, 200);
      }
      await canceledRead;
      await closedByGo;
      assert.equal(otherResponse.destroyed, false);
      otherResponse.setHeader("Content-Type", "application/json");
      otherResponse.end(JSON.stringify({ kind: "NamespaceList", apiVersion: "v1", items: [{ metadata: { name: "unaffected" } }] }));
      const result = await otherRead;
      if (result instanceof Error) throw result;
      assert.equal(result.items[0].metadata.name, "unaffected");
      await assert.rejects(gateway.listGoNamespaces(cluster.id), /disconnected/);
    }

    assert.equal((await call("POST", "open")).status, 200);
    const data = await gateway.listGoNamespaces(cluster.id);
    assert.deepEqual(
      data.items.map(({ metadata }) => metadata.name),
      ["replacement"],
    );
  } finally {
    await gateway.close();
  }
});

test("Logs tab displays Go Pod log lines and closing it cancels the real upstream stream", { timeout: 120_000 }, async (t) => {
  const { executable, temp } = await buildHelper(t);
  const apiEvents = new EventEmitter();
  let namespaceReads = 0;
  let discoveryReads = 0;
  const objectReads = [];
  let rejectNextPage = false;
  const discoveryGate = Promise.withResolvers();
  const discovery = {
    "/api": { kind: "APIVersions", apiVersion: "v1", versions: ["v1"] },
    "/apis": {
      kind: "APIGroupList",
      apiVersion: "v1",
      groups: [{ name: "example.com", versions: [{ groupVersion: "example.com/v1", version: "v1" }], preferredVersion: { groupVersion: "example.com/v1", version: "v1" } }],
    },
    "/api/v1": { kind: "APIResourceList", apiVersion: "v1", groupVersion: "v1", resources: [{ name: "pods", kind: "Pod", namespaced: true, verbs: ["get", "list"] }] },
    "/apis/example.com/v1": {
      kind: "APIResourceList",
      apiVersion: "v1",
      groupVersion: "example.com/v1",
      resources: [{ name: "widgets", kind: "Widget", namespaced: false, shortNames: ["wd"], verbs: ["get", "list"] }],
    },
  };
  let denyNamespaces = true;
  const apiServer = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    if (Object.hasOwn(discovery, url.pathname)) {
      discoveryReads++;
      response.setHeader("Content-Type", "application/json");
      if (url.pathname === "/apis") {
        apiEvents.emit("discovery");
        void discoveryGate.promise.then(() => response.end(JSON.stringify(discovery[url.pathname])));
      } else {
        response.end(JSON.stringify(discovery[url.pathname]));
      }
      return;
    }
    if (url.pathname === "/apis/example.com/v1/widgets") {
      const cursor = url.searchParams.get("continue");
      objectReads.push([url.pathname, url.searchParams.get("limit"), cursor]);
      response.setHeader("Content-Type", "application/json");
      if (cursor && rejectNextPage) {
        response.writeHead(403);
        response.end(JSON.stringify({ kind: "Status", apiVersion: "v1", status: "Failure", reason: "Forbidden", code: 403 }));
        return;
      }
      response.end(
        JSON.stringify({
          kind: "WidgetList",
          apiVersion: "example.com/v1",
          metadata: cursor ? {} : { continue: "page-two" },
          items: [{ metadata: { name: cursor ? "second" : "first", uid: cursor ? "widget-2" : "widget-1" } }],
        }),
      );
      return;
    }
    if (url.pathname === "/api/v1/namespaces") {
      namespaceReads++;
      response.setHeader("Content-Type", "application/json");
      if (denyNamespaces) {
        response.writeHead(403);
        response.end(JSON.stringify({ kind: "Status", apiVersion: "v1", status: "Failure", reason: "Forbidden", code: 403 }));
      } else {
        response.end(JSON.stringify({ kind: "NamespaceList", apiVersion: "v1", items: [{ metadata: { name: "test" } }] }));
      }
      return;
    }
    if (url.pathname === "/api/v1/namespaces/test/pods/logger") {
      response.setHeader("Content-Type", "application/json");
      response.end(
        JSON.stringify({
          kind: "Pod",
          apiVersion: "v1",
          metadata: { name: "logger", namespace: "test", annotations: { "kubectl.kubernetes.io/default-container": "app" } },
          spec: { containers: [{ name: "sidecar" }, { name: "app" }] },
        }),
      );
      return;
    }
    if (url.pathname !== "/api/v1/namespaces/test/pods/logger/log") {
      response.writeHead(404).end();
      return;
    }
    if (url.searchParams.get("previous") === "true") {
      assert.equal(url.searchParams.get("container"), "app");
      response.writeHead(200, { "Content-Type": "text/plain" });
      response.end(`${"x".repeat(9000)}\nlast without newline`);
      return;
    }
    apiEvents.emit("request", url, once(response, "close"));
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.write(Buffer.from([0x66, 0x69, 0x72, 0x73, 0x74, 0x0d]));
    response.write(Buffer.from([0x0a, 0xe2]));
    setTimeout(() => {
      if (!response.destroyed) response.write(Buffer.from([0x82, 0xac, 0x0a]));
    }, 20);
  });
  apiServer.listen(0, "127.0.0.1");
  await once(apiServer, "listening");
  t.after(() => {
    apiServer.closeAllConnections();
    return new Promise((resolve) => apiServer.close(resolve));
  });
  const appDataRoot = path.join(temp, "profile");
  const source = path.join(temp, "kubeconfig");
  await fs.writeFile(
    source,
    JSON.stringify({
      apiVersion: "v1",
      kind: "Config",
      "current-context": "fixture",
      contexts: [{ name: "fixture", context: { cluster: "fixture" } }],
      clusters: [{ name: "fixture", cluster: { server: `http://127.0.0.1:${apiServer.address().port}` } }],
    }),
  );
  const cluster = new ConfigStore(appDataRoot).importCluster(source, "fixture");
  const gateway = await startGateway({
    appDataRoot,
    appVersion: "test",
    sessionToken: "test",
    log() {},
    clusterHelperPath: executable,
    ...runtimeOptions(undefined),
    spawnKubectl() {
      assert.fail("Go mode must not spawn kubectl for namespaces or Pod follow");
    },
  });
  try {
    const call = (route, method = "POST") => fetch(`${gateway.baseUrl}/clusters/${route}`, { method, headers: { "X-KubeDeck-Token": "test" } });
    assert.equal((await call(`${cluster.id}/namespaces`, "GET")).status, 409);
    const denied = await call(`${cluster.id}/open`);
    assert.equal(denied.status, 502);
    assert.equal((await denied.json()).detail.code, "FORBIDDEN");
    assert.deepEqual(await (await call("last/open")).json(), { cluster: null });

    denyNamespaces = false;
    const opened = await call(`${cluster.id}/open`);
    assert.equal(opened.status, 200);
    assert.equal((await opened.json()).namespaces[0].metadata.name, "test");
    assert.equal((await call("last/open")).status, 200);
    assert.equal((await (await call(`${cluster.id}/namespaces`, "GET")).json()).items[0].metadata.name, "test");
    assert.equal(namespaceReads, 4, "each operation reads namespaces once");
    const runtime = await migrationRuntime(gateway);
    assert.equal(runtime.podLogsFollow, "go");
    assert.equal(runtime.namespaces, "go");
    assert.equal(runtime.discovery, "go");
    assert.equal(runtime.resourceLists, "go");
    const discoveryRoute = `${gateway.baseUrl}/clusters/${cluster.id}/resource-definitions`;
    const headers = { "X-KubeDeck-Token": "test" };
    const started = once(apiEvents, "discovery", { signal: AbortSignal.timeout(6000) });
    const abort = new AbortController();
    const abandoned = assert.rejects(fetch(discoveryRoute, { headers, signal: abort.signal }), { name: "AbortError" });
    await started;
    const anotherReader = fetch(discoveryRoute, { headers });
    abort.abort();
    await abandoned;
    discoveryGate.resolve();
    const definitions = await (await anotherReader).json();
    assert.deepEqual(
      definitions.items.find((item) => item.name === "widgets"),
      {
        name: "widgets",
        namespaced: false,
        shortNames: "wd",
        kind: "Widget",
        apiGroup: "example.com/v1",
        verbs: "get,list",
      },
    );
    const discoveryCount = discoveryReads;
    assert.equal(discoveryCount, 4);
    assert.deepEqual(await (await call(`${cluster.id}/resource-definitions`, "GET")).json(), { ...definitions, cached: true });
    assert.equal(discoveryReads, discoveryCount);

    const listed = await call(`${cluster.id}/resources/wd?namespace=test`, "GET");
    assert.equal(listed.status, 200);
    const list = await listed.json();
    assert.equal(list.rawCount, 2);
    assert.deepEqual(
      list.items.map((row) => [row.name, row.kind, row.uid]),
      [
        ["first", "Widget", "widget-1"],
        ["second", "Widget", "widget-2"],
      ],
    );
    assert.deepEqual(objectReads, [
      ["/apis/example.com/v1/widgets", "500", null],
      ["/apis/example.com/v1/widgets", "500", "page-two"],
    ]);
    assert.equal(discoveryReads, discoveryCount, "the table reuses the discovery catalog");

    rejectNextPage = true;
    const rejectedList = await call(`${cluster.id}/resources/widgets.example.com?namespace=all`, "GET");
    assert.equal(rejectedList.status, 502);
    const failure = await rejectedList.json();
    assert.equal(failure.detail.code, "FORBIDDEN");
    assert.equal(failure.items, undefined, "a failed final page must not publish the first page");

    const { loadComponent, mount, React } = require("./helpers/dom.cjs");
    const { usePodDrawerLogs } = loadComponent("hooks/usePodDrawerLogs.ts");
    const savedSocket = globalThis.WebSocket;
    globalThis.WebSocket = class extends WebSocket {
      constructor(url) {
        super(url, { origin: "http://127.0.0.1:5173" });
      }
    };
    const displayed = new EventEmitter();
    const { emptyLogs, logText } = loadComponent("utils/logHistory.ts");
    let history = emptyLogs;
    let logs;
    const setContent = (next) => {
      history = typeof next === "function" ? next(history) : next;
      const text = logText(history);
      if (text.includes("€")) displayed.emit("lines", text);
    };
    const row = { uid: "logger", name: "logger", namespace: "test", containers: ["app"] };
    const setError = () => {};
    const api = {
      podLogs: async () => "",
      podLogsStreamUrl: () => `${gateway.baseUrl.replace("http:", "ws:")}/clusters/${cluster.id}/pods/test/logger/logs/stream?token=test&container=app&tail=17&timestamps=1`,
      parsePodLogsStreamMessage: JSON.parse,
    };
    function Tab() {
      logs = usePodDrawerLogs({
        api,
        clusterId: cluster.id,
        pod: row,
        resource: "pods",
        tab: "logs",
        currentObjectKey: "pods/test/logger",
        isDeploymentResource: false,
        setContent,
        setError,
      });
      return null;
    }
    const view = mount(React.createElement(Tab));
    let unmounted = false;
    try {
      const requested = once(apiEvents, "request", { signal: AbortSignal.timeout(6000) });
      const lines = once(displayed, "lines", { signal: AbortSignal.timeout(6000) });
      void lines.catch(() => {});
      await React.act(async () => {
        logs.setLogsFollow(true);
      });
      let canceled;
      await React.act(async () => {
        const [request, completion] = await requested;
        assert.deepEqual(Object.fromEntries(request.searchParams), { container: "app", follow: "true", tailLines: "17", timestamps: "true" });
        assert.deepEqual(await lines, ["first\n€"]);
        canceled = completion;
      });
      view.unmount();
      unmounted = true;
      await canceled;

      const finite = new WebSocket(`${gateway.baseUrl.replace("http:", "ws:")}/clusters/${cluster.id}/pods/test/logger/logs/stream?token=test&previous=1`, { origin: "http://127.0.0.1:5173" });
      const frames = [];
      finite.on("message", (data) => frames.push(JSON.parse(String(data))));
      try {
        const [code] = await once(finite, "close", { signal: AbortSignal.timeout(6000) });
        assert.equal(code, 1000);
        assert.deepEqual(
          frames.filter((frame) => frame.type === "lines").flatMap((frame) => frame.lines),
          [`${"x".repeat(8000)}…`, "last without newline"],
        );
        assert.deepEqual(frames.at(-1), { type: "ended", exitCode: 0 });
      } finally {
        finite.terminate();
      }
    } finally {
      if (!unmounted) view.unmount();
      globalThis.WebSocket = savedSocket;
    }
  } finally {
    await gateway.close();
  }
});

test("Go LIST/WATCH shares the initial snapshot, resumes after 410 and cancels on disconnect", { timeout: 120_000 }, async (t) => {
  const { executable, temp } = await buildHelper(t);
  const started = new EventEmitter();
  let lists = 0;
  let revision = "10";
  const fixtures = {
    "/api": { kind: "APIVersions", apiVersion: "v1", versions: ["v1"] },
    "/apis": {
      kind: "APIGroupList",
      apiVersion: "v1",
      groups: [{ name: "example.com", versions: [{ groupVersion: "example.com/v1", version: "v1" }], preferredVersion: { groupVersion: "example.com/v1", version: "v1" } }],
    },
    "/api/v1": { kind: "APIResourceList", apiVersion: "v1", groupVersion: "v1", resources: [] },
    "/apis/example.com/v1": {
      kind: "APIResourceList",
      apiVersion: "v1",
      groupVersion: "example.com/v1",
      resources: [{ name: "widgets", kind: "Widget", namespaced: true, verbs: ["get", "list", "watch"] }],
    },
    "/api/v1/namespaces": { kind: "NamespaceList", apiVersion: "v1", items: [] },
  };
  const widget = (name, namespace, resourceVersion) => ({
    kind: "Widget",
    apiVersion: "example.com/v1",
    metadata: { name, namespace, uid: name, resourceVersion },
  });
  const event = (reason, timestamp, involved) => ({
    kind: "Event",
    apiVersion: "v1",
    metadata: { uid: reason, name: reason, namespace: "shop" },
    involvedObject: { name: "initial", kind: "Widget", namespace: "shop", ...involved },
    reason,
    lastTimestamp: timestamp,
  });
  const manifest = { ...widget("initial", "shop", "10"), spec: { number: 0, text: "0", note: "first\nsecond\n", enabled: false, nullable: null, nested: [{ x: "yes", date: "2026-01-02" }] } };
  fixtures["/apis/example.com/v1/namespaces/shop/widgets/initial"] = { ...manifest, metadata: { ...manifest.metadata, managedFields: [{ manager: "fixture" }] } };
  fixtures["/api/v1/namespaces/shop/pods/logger"] = { apiVersion: "v1", kind: "Pod", metadata: { name: "logger", namespace: "shop" } };
  const heldYaml = Promise.withResolvers(),
    cancelledYaml = Promise.withResolvers();
  fixtures["/api/v1/namespaces/shop/events"] = {
    kind: "EventList",
    apiVersion: "v1",
    items: [
      event("older", "2026-01-01T10:00:00Z", { uid: "initial" }),
      event("newer", "2026-01-01T11:00:00Z", { uid: "initial" }),
      event("recreated", "2026-01-01T12:00:00Z", { uid: "different-object" }),
      event("other-kind", "2026-01-01T13:00:00Z", { kind: "Pod" }),
      event("other-namespace", "2026-01-01T14:00:00Z", { namespace: "other" }),
    ],
  };
  let endpointSelector;
  const api = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    response.setHeader("Content-Type", "application/json");
    if (url.pathname === "/api/v1/namespaces/shop/pods/denied") {
      response.writeHead(403).end(JSON.stringify({ kind: "Status", apiVersion: "v1", status: "Failure", code: 403, reason: "Forbidden", message: "private-stderr" }));
      return;
    }
    if (url.pathname === "/api/v1/namespaces/shop/pods/slow") {
      response.once("close", cancelledYaml.resolve);
      heldYaml.resolve();
      return;
    }
    if (Object.hasOwn(fixtures, url.pathname)) {
      response.end(JSON.stringify(fixtures[url.pathname]));
      return;
    }
    if (url.pathname === "/apis/discovery.k8s.io/v1/namespaces/all/endpointslices") {
      endpointSelector = url.searchParams.get("labelSelector");
      response.end(
        JSON.stringify({
          kind: "EndpointSliceList",
          apiVersion: "discovery.k8s.io/v1",
          items: [{ endpoints: [{ addresses: Array.from({ length: 100 }, (_, index) => `10.0.0.${index + 1}`) }, { addresses: ["10.0.1.1"], conditions: { ready: false } }] }],
        }),
      );
      return;
    }
    if (url.pathname !== "/apis/example.com/v1/widgets") {
      response.writeHead(404).end();
      return;
    }
    if (url.searchParams.get("watch") === "true") {
      response.flushHeaders();
      started.emit("watch", { url, response, closed: once(response, "close") });
      return;
    }
    lists++;
    response.end(
      JSON.stringify({
        kind: "WidgetList",
        apiVersion: "example.com/v1",
        metadata: { resourceVersion: revision },
        items: [widget(revision === "10" ? "initial" : "after-relist", "shop", revision), widget("other-namespace", "other", revision)],
      }),
    );
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  t.after(() => {
    api.closeAllConnections();
    return new Promise((resolve) => api.close(resolve));
  });
  const source = path.join(temp, "profile.yaml");
  await fs.writeFile(
    source,
    JSON.stringify({
      apiVersion: "v1",
      kind: "Config",
      "current-context": "fixture",
      contexts: [{ name: "fixture", context: { cluster: "fixture" } }],
      clusters: [{ name: "fixture", cluster: { server: `http://127.0.0.1:${api.address().port}` } }],
    }),
  );
  const appDataRoot = path.join(temp, "profile");
  const store = new ConfigStore(appDataRoot);
  const cluster = store.importCluster(source, "fixture");
  const settings = store.load();
  settings.settings.kubectlPath = await buildKubectlFixture(temp);
  store.save(settings, false);
  const gateway = await startGateway({
    appDataRoot,
    appVersion: "test",
    sessionToken: "test",
    log() {},
    clusterHelperPath: executable,
    ...runtimeOptions(undefined),
    spawnKubectl() {
      assert.fail("Go watch must not spawn kubectl");
    },
  });
  const headers = { "X-KubeDeck-Token": "test", "Content-Type": "application/json" };
  const clusterRoute = `/clusters/${cluster.id}`;
  function call(route, method = "GET", body) {
    return fetch(`${gateway.baseUrl}${clusterRoute}${route}`, { method, headers, body: body && JSON.stringify(body) });
  }
  let ws;
  try {
    assert.equal((await call("/open", "POST")).status, 200);
    const eventsResponse = await call("/resources/widgets.example.com/shop/initial/events");
    assert.equal(eventsResponse.status, 200);
    const events = await eventsResponse.json();
    assert.equal(events.rawCount, 2);
    assert.deepEqual(
      events.items.map(({ reason, lastTimestamp }) => [reason, lastTimestamp]),
      [
        ["newer", "2026-01-01T11:00:00Z"],
        ["older", "2026-01-01T10:00:00Z"],
      ],
    );

    const endpointResponse = await call("/resources/services/all/web/endpoints");
    assert.equal(endpointResponse.status, 200);
    const endpoints = await endpointResponse.json();
    assert.equal(endpointSelector, "kubernetes.io/service-name=web");
    assert.deepEqual([endpoints.ready, endpoints.notReady, endpoints.total, endpoints.items.length, endpoints.truncated], [100, 1, 101, 100, true]);
    const unsupported = await call("/resources/pods/all/web/endpoints");
    assert.equal(unsupported.status, 400);
    assert.equal((await unsupported.json()).detail.code, "UNSUPPORTED_RESOURCE_ENDPOINTS");

    const yaml = await call("/resources/widgets.example.com/shop/initial/yaml");
    assert.equal(yaml.headers.get("content-type"), "text/plain; charset=utf-8");
    const parse = require("yaml").parse;
    const nativeText = await yaml.text();
    assert.deepEqual(parse(nativeText), manifest);
    if (process.env.KUBEDECK_TEST_KUBECTL) {
      const run = require("node:util").promisify(require("node:child_process").execFile);
      const samples = { cli: [], go: [] };
      for (let i = 0; i < 11; i++) {
        const start = performance.now();
        const { stdout } = await run(
          process.env.KUBEDECK_TEST_KUBECTL,
          ["--kubeconfig", source, "--cache-dir", path.join(temp, "discovery-cache"), "get", "widgets.example.com", "initial", "-n", "shop", "-o", "yaml"],
          { timeout: 10000 },
        );
        const split = performance.now();
        const text = await (await call("/resources/widgets.example.com/shop/initial/yaml")).text();
        if (i) {
          samples.cli.push(split - start);
          samples.go.push(performance.now() - split);
        }
        assert.deepEqual(parse(text), parse(stdout));
      }
      t.diagnostic("YAML median ms " + JSON.stringify(Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, v.sort((a, b) => a - b)[5]]))));
    }
    assert.equal(yaml.headers.get("cache-control"), "no-store");
    const cli = settings.settings.kubectlPath;
    settings.settings.kubectlPath = path.join(temp, "missing-kubectl");
    store.save(settings, false);
    assert.deepEqual(parse(await (await call("/pods/shop/logger/yaml")).text()), fixtures["/api/v1/namespaces/shop/pods/logger"]);
    const deniedYaml = await (await call("/pods/shop/denied/yaml")).json();
    assert.equal(deniedYaml.detail.code, "FORBIDDEN");
    assert.doesNotMatch(JSON.stringify(deniedYaml), /private-stderr/);
    const missingYaml = await (await call("/pods/shop/missing/yaml")).json();
    assert.equal(missingYaml.detail.code, "NOT_FOUND");
    const abort = new AbortController();
    const waiting = assert.rejects(fetch(gateway.baseUrl + clusterRoute + "/pods/shop/slow/yaml", { headers, signal: abort.signal }), { name: "AbortError" });
    await heldYaml.promise;
    abort.abort();
    await Promise.all([waiting, cancelledYaml.promise]);
    settings.settings.kubectlPath = cli;
    settings.settings.directApi = false;
    store.save(settings, false);
    for (const operation of ["yaml", "cordon", "uncordon", "describe"]) assert.ok((await migrationRuntime(gateway)).operations.find((r) => r.operations.includes(operation)).requiresKubectl);
    const legacy = await call("/resources/widgets.example.com/shop/initial/yaml");
    assert.equal(await legacy.text(), 'apiVersion: example.com/v1\nkind: Widget\nspec:\n  number: 0\n  text: "0"\n  note: |\n    first\n    second\n');
    settings.settings.directApi = true;
    store.save(settings, false);
    const operations = (await migrationRuntime(gateway)).operations;
    for (const operation of ["yaml", "cordon", "uncordon"]) assert.equal(operations.find((r) => r.operations.includes(operation)).requiresKubectl, false);
    assert.ok(operations.find((r) => r.operations.includes("describe")).requiresKubectl);
    const described = await call("/pods/shop/logger/describe");
    assert.equal(described.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(await described.text(), "Name: logger\n");
    const deniedDescribe = await call("/pods/shop/denied/describe");
    assert.equal(deniedDescribe.status, 502);
    const deniedBody = await deniedDescribe.json();
    assert.equal(deniedBody.detail.code, "FORBIDDEN");
    assert.match(deniedBody.detail.rawStderr, /redacted sensitive line/);
    assert.doesNotMatch(deniedBody.detail.rawStderr, /fixture-private-stderr/);

    const received = new EventEmitter();
    ws = new WebSocket(`${gateway.baseUrl.replace("http:", "ws:")}${clusterRoute}/resources/widgets.example.com/watch-events?namespace=all&token=test`, {
      origin: "http://127.0.0.1:5173",
    });
    ws.on("message", (frame) => {
      const event = JSON.parse(String(frame));
      if (event.type === "resource.changed") received.emit(event.eventType, event);
      if (event.type === "watch.ended") received.emit("ended", event);
    });
    await once(ws, "open", { signal: AbortSignal.timeout(6000) });
    const firstStarted = once(started, "watch", { signal: AbortSignal.timeout(6000) });
    const [watchReply, tableReply] = await Promise.all([call("/watches", "POST", { resource: "widgets.example.com", namespace: "all" }), call("/resources/widgets.example.com?namespace=all")]);
    assert.equal(watchReply.status, 200);
    assert.equal((await tableReply.json()).rawCount, 2);
    const [first] = await firstStarted;
    assert.equal(first.url.searchParams.get("resourceVersion"), "10");
    assert.equal(lists, 1);

    const change = once(received, "ADDED", { signal: AbortSignal.timeout(3000) });
    first.response.write(`${JSON.stringify({ type: "ADDED", object: widget("live", "shop", "11") })}\n`);
    assert.equal((await change)[0].name, "live");
    const scoped = await (await call("/resources/widgets.example.com?namespace=shop&forceRefresh=1")).json();
    assert.deepEqual(scoped.items.map((row) => row.name).sort(), ["initial", "live"]);
    assert.equal(lists, 1);

    revision = "20";
    const resynced = once(received, "RESYNC", { signal: AbortSignal.timeout(6000) });
    const resumed = once(started, "watch", { signal: AbortSignal.timeout(6000) });
    first.response.end(`${JSON.stringify({ type: "ERROR", object: { kind: "Status", apiVersion: "v1", status: "Failure", reason: "Expired", code: 410 } })}\n`);
    await resynced;
    const [second] = await resumed;
    assert.equal(second.url.searchParams.get("resourceVersion"), "20");
    assert.equal(lists, 2);
    const after = await (await call("/resources/widgets.example.com?namespace=shop&forceRefresh=1")).json();
    assert.deepEqual(
      after.items.map((row) => row.name),
      ["after-relist"],
    );
    revision = "30";
    const relistedAfterReset = once(received, "RESYNC", { signal: AbortSignal.timeout(6000) });
    const restartedAfterReset = once(started, "watch", { signal: AbortSignal.timeout(6000) });
    second.response.destroy();
    await relistedAfterReset;
    const [third] = await restartedAfterReset;
    assert.equal(third.url.searchParams.get("resourceVersion"), "30");
    assert.equal(lists, 3);

    const stoppedByRBAC = once(received, "ended", { signal: AbortSignal.timeout(6000) });
    third.response.end(`${JSON.stringify({ type: "ERROR", object: { kind: "Status", apiVersion: "v1", status: "Failure", reason: "Forbidden", code: 403 } })}\n`);
    assert.equal((await stoppedByRBAC)[0].status, "failed");
    await third.closed;

    const restarted = once(started, "watch", { signal: AbortSignal.timeout(6000) });
    assert.equal((await call("/watches", "POST", { resource: "widgets.example.com", namespace: "all" })).status, 200);
    const [active] = await restarted;
    assert.equal((await call("/disconnect", "POST")).status, 200);
    await active.closed;
  } finally {
    ws?.terminate();
    await gateway.close();
  }
});

test("Go serves table metrics, quotas, disk and sampled history on the selected cluster", { timeout: 120_000 }, async (t) => {
  const { executable, temp } = await buildHelper(t);
  const startedDisk = new EventEmitter();
  const calls = [];
  let metricsAvailable = true;
  let diskAllowed = false;
  let heldPodMetrics;
  const sampledAt = new Date().toISOString();
  const typedList = (kind, items, version = "v1") => ({ kind: `${kind}List`, apiVersion: version, items });
  const fixtures = {
    "/api": { kind: "APIVersions", apiVersion: "v1", versions: ["v1"] },
    "/apis": { kind: "APIGroupList", apiVersion: "v1", groups: [] },
    "/api/v1": {
      kind: "APIResourceList",
      apiVersion: "v1",
      groupVersion: "v1",
      resources: [
        { name: "pods", kind: "Pod", namespaced: true, verbs: ["get", "list"] },
        { name: "namespaces", kind: "Namespace", namespaced: false, verbs: ["get", "list"] },
        { name: "nodes", kind: "Node", namespaced: false, verbs: ["get", "list"] },
      ],
    },
    "/api/v1/namespaces": typedList("Namespace", [{ metadata: { name: "shop", uid: "shop" } }]),
    "/api/v1/namespaces/shop/pods": typedList("Pod", [{ metadata: { name: "observer", namespace: "shop", uid: "observer" } }, { metadata: { name: "zero", namespace: "shop", uid: "zero" } }]),
    "/api/v1/nodes": typedList("Node", [{ metadata: { name: "control", uid: "control" }, status: { allocatable: { cpu: "2", memory: "2Gi" } } }]),
    "/api/v1/resourcequotas": typedList("ResourceQuota", [{ metadata: { namespace: "shop" }, status: { hard: { "limits.cpu": "2" } } }]),
    "/apis/metrics.k8s.io/v1beta1/nodes": typedList("NodeMetrics", [{ metadata: { name: "control" }, usage: { cpu: "1000m", memory: "1Gi" } }], "metrics.k8s.io/v1beta1"),
  };
  const sampledPods = typedList(
    "PodMetrics",
    [
      { metadata: { name: "observer", namespace: "shop" }, timestamp: sampledAt, containers: [{ usage: { cpu: "1234567n" } }] },
      { metadata: { name: "zero", namespace: "shop" }, timestamp: sampledAt, containers: [{ usage: { cpu: "0", memory: "0" } }] },
    ],
    "metrics.k8s.io/v1beta1",
  );
  const diskPath = "/api/v1/nodes/control/proxy/stats/summary";
  const api = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    calls.push(url.pathname);
    response.setHeader("Content-Type", "application/json");
    const fail = (status, reason) => {
      response.writeHead(status);
      response.end(JSON.stringify({ kind: "Status", apiVersion: "v1", status: "Failure", reason, code: status }));
    };
    if (url.pathname === `/slow${diskPath}`) {
      startedDisk.emit("started", once(response, "close"));
      return;
    }
    const pathname = url.pathname.replace(/^\/slow(?=\/)/, "");
    if (pathname === diskPath) {
      if (!diskAllowed) fail(403, "Forbidden");
      else response.end(JSON.stringify({ node: { fs: { usedBytes: 40, availableBytes: 60, capacityBytes: 100 } } }));
    } else if (pathname.startsWith("/apis/metrics.k8s.io/") && !metricsAvailable) {
      fail(404, "NotFound");
    } else if (pathname === "/apis/metrics.k8s.io/v1beta1/pods" || pathname === "/apis/metrics.k8s.io/v1beta1/namespaces/shop/pods") {
      if (heldPodMetrics && pathname.includes("/namespaces/")) {
        heldPodMetrics = response;
        startedDisk.emit("pod-metrics");
      } else {
        response.end(JSON.stringify(sampledPods));
      }
    } else if (Object.hasOwn(fixtures, pathname)) {
      response.end(JSON.stringify(fixtures[pathname]));
    } else {
      fail(404, "NotFound");
    }
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  t.after(() => {
    api.closeAllConnections();
    return new Promise((resolve) => api.close(resolve));
  });
  const appDataRoot = path.join(temp, "profile");
  const store = new ConfigStore(appDataRoot);
  async function importProfile(name, prefix) {
    const file = path.join(temp, name);
    await fs.writeFile(
      file,
      JSON.stringify({
        apiVersion: "v1",
        kind: "Config",
        "current-context": "fixture",
        contexts: [{ name: "fixture", context: { cluster: "fixture", namespace: "shop" } }],
        clusters: [{ name: "fixture", cluster: { server: `http://127.0.0.1:${api.address().port}${prefix}` } }],
      }),
    );
    return store.importCluster(file, name);
  }
  const main = await importProfile("main", "");
  const slow = await importProfile("slow", "/slow");
  const gateway = await startGateway({
    appDataRoot,
    appVersion: "test",
    sessionToken: "test",
    log() {},
    clusterHelperPath: executable,
    ...runtimeOptions(undefined),
    spawnKubectl() {
      assert.fail("metrics fixtures use Go without kubectl");
    },
  });
  const headers = { "X-KubeDeck-Token": "test" };
  function call(profile, route, method = "GET") {
    return fetch(`${gateway.baseUrl}/clusters/${profile.id}${route}`, { method, headers });
  }
  try {
    assert.equal((await call(main, "/open", "POST")).status, 200);
    const pods = await (await call(main, "/resources/pods?namespace=_cluster")).json();
    assert.equal(pods.rawCount, 2);
    assert.equal(pods.items.find((row) => row.name === "observer").podCpuUsageValue, 2);
    assert.equal(pods.items.find((row) => row.name === "observer").podMemoryUsageValue, undefined);
    assert.equal(pods.items.find((row) => row.name === "zero").podMemoryUsageValue, 0);
    assert.ok(calls.includes("/apis/metrics.k8s.io/v1beta1/namespaces/shop/pods"));

    let usage;
    for (let attempt = 0; attempt < 50; attempt++) {
      usage = (await (await call(main, "/pod-usage?namespace=shop")).json()).items.find((row) => row.pod === "observer");
      if (usage) break;
      await delay(25);
    }
    assert.equal(usage?.cpuMillicores, 1);
    assert.equal(usage.memoryBytes, null);
    const history = await (await call(main, "/resources/pods/shop/observer/usage-history")).json();
    assert.equal(history.pod.cpu.avg, 1.235, "the stored series keeps precision before rounding for pod-usage");

    heldPodMetrics = true;
    const pendingMetrics = once(startedDisk, "pod-metrics", { signal: AbortSignal.timeout(6000) });
    const slowPods = call(main, "/resources/pods?namespace=_cluster");
    await pendingMetrics;
    try {
      const rowResponse = await Promise.race([slowPods, delay(3000, null, { ref: false })]);
      assert.ok(rowResponse, "pod table waited for a blocked metrics response");
      assert.equal((await rowResponse.json()).rawCount, 2);
    } finally {
      if (heldPodMetrics && typeof heldPodMetrics.end === "function") heldPodMetrics.end(JSON.stringify(sampledPods));
      heldPodMetrics = undefined;
    }

    const denied = await call(main, "/resources/nodes/_cluster/control/metrics");
    assert.equal(denied.status, 502);
    assert.equal((await denied.json()).detail.code, "FORBIDDEN");
    diskAllowed = true;
    const disk = await (await call(main, "/resources/nodes/_cluster/control/metrics")).json();
    assert.equal(disk.diskUsagePercent, 40);
    const nodes = await (await call(main, "/resources/nodes")).json();
    assert.equal(nodes.items[0].cpuUsagePercentValue, 50);

    metricsAvailable = false;
    const namespaces = await (await call(main, "/resources/namespaces")).json();
    assert.equal(namespaces.items[0].namespaceCpuUsedValue, null);
    assert.equal(namespaces.items[0].namespaceCpuQuotaValue, 2000);

    assert.equal((await call(slow, "/open", "POST")).status, 200);
    const starting = once(startedDisk, "started", { signal: AbortSignal.timeout(6000) });
    const slowRead = call(slow, "/resources/nodes/_cluster/control/metrics");
    const [closed] = await starting;
    assert.equal((await call(slow, "/disconnect", "POST")).status, 200);
    await closed;
    assert.equal((await slowRead).status, 502);
    assert.equal((await (await call(main, "/resources/nodes/_cluster/control/metrics")).json()).diskUsagePercent, 40);
  } finally {
    await gateway.close();
  }
});

test("Go panels share warning lists, retain partial results and cancel upstream reads", { timeout: 120000 }, async (t) => {
  // Keep the outer deadline. Identify which simulated upstream stopped
  // responding, and distinguish a suspended test process from a slow HTTP call.
  let phase = "build helper";
  let lastTick = Date.now();
  const heartbeat = setInterval(() => {
    const elapsed = Date.now() - lastTick;
    if (elapsed > 5000) t.diagnostic("Timer gap " + elapsed + "ms during " + phase);
    lastTick = Date.now();
  }, 1000);
  heartbeat.unref();
  t.after(() => clearInterval(heartbeat));
  async function waitFor(label, pending) {
    phase = label;
    let timer;
    const started = Date.now();
    try {
      return await Promise.race([
        pending,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(label + " did not finish in 10s")), 10000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      t.diagnostic(label + " " + (Date.now() - started) + "ms");
    }
  }
  const { executable, temp } = await buildHelper(t);
  const { Agent } = require("node:http");
  const { clearAggregateSourceCache } = require("../dist/main/backend/cache/aggregateSourceCache");
  // Gateway calls use fetch. The helper uses node:http, so its sockets
  // include response headers and errors, even when the body is discarded.
  const sockets = [];
  const connect = Agent.prototype.createConnection;
  t.mock.method(Agent.prototype, "createConnection", function (...args) {
    const socket = connect.apply(this, args);
    sockets.push(socket);
    return socket;
  });
  const totalBytes = () => sockets.reduce((total, socket) => total + socket.bytesRead, 0);
  const discovery = {
    "/api": { kind: "APIVersions", apiVersion: "v1", versions: ["v1"] },
    "/apis": {
      kind: "APIGroupList",
      apiVersion: "v1",
      groups: [{ name: "example.com", versions: [{ groupVersion: "example.com/v1", version: "v1" }], preferredVersion: { groupVersion: "example.com/v1", version: "v1" } }],
    },
    "/api/v1": { kind: "APIResourceList", apiVersion: "v1", groupVersion: "v1", resources: [{ name: "pods", kind: "Pod", namespaced: true, verbs: ["get", "list", "watch"] }] },
    "/apis/example.com/v1": {
      kind: "APIResourceList",
      apiVersion: "v1",
      groupVersion: "example.com/v1",
      resources: [{ name: "widgets", kind: "Widget", namespaced: false, shortNames: ["wd"], verbs: ["get", "list"] }],
    },
  };

  const calls = [];
  let hold;
  let watchReady = Promise.withResolvers();
  let denyPods = false;
  let denyDiscovery = false;
  const pod = { kind: "Pod", apiVersion: "v1", metadata: { name: "widget", namespace: "shop", uid: "p", ownerReferences: [{ kind: "ReplicaSet", name: "rs" }] } };
  const api = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const route = url.pathname;
    const kind = route.split("/").at(-1);
    calls.push(url);
    res.setHeader("Content-Type", "application/json");
    const send = (value) => res.end(JSON.stringify(value));
    if (route === "/api/v1/pods" && url.searchParams.get("watch") === "true") {
      res.flushHeaders();
      watchReady.resolve(res);
      return;
    }
    if (denyPods && route === "/api/v1/pods") {
      res.statusCode = 403;
      return send({ kind: "Status", apiVersion: "v1", status: "Failure", code: 403, reason: "Forbidden" });
    }
    if (hold && !route.endsWith("/pods/widget")) {
      const closed = Promise.withResolvers();
      res.once("close", closed.resolve);
      hold.closed.push(closed.promise);
      hold.started.resolve();
      return;
    }
    if ((denyDiscovery && Object.hasOwn(discovery, route)) || kind === "deployments" || kind === "services") {
      res.statusCode = 403;
      return send({ kind: "Status", apiVersion: "v1", status: "Failure", code: 403, reason: "Forbidden" });
    }
    if (Object.hasOwn(discovery, route)) return send(discovery[route]);
    if (kind === "namespaces") return send({ kind: "NamespaceList", apiVersion: "v1", items: [] });
    if (route.endsWith("/pods/widget")) return send(pod);
    let items = [];
    if (kind === "pods") items = route.includes("/first/") ? Array.from({ length: 12 }, (_, i) => ({ metadata: { name: "widget-" + i, namespace: "first", uid: String(i) } })) : [pod];
    if (kind === "widgets") items = [{ kind: "Widget", apiVersion: "example.com/v1", metadata: { name: "widget-test", uid: "cr" } }];
    if (kind === "replicasets") items = [{ metadata: { name: "rs", namespace: "shop", ownerReferences: [{ kind: "Deployment", name: "web" }] } }];
    return send({ kind: kind === "pods" ? "PodList" : "List", apiVersion: "v1", metadata: { resourceVersion: "10" }, items });
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  t.after(() => {
    api.closeAllConnections();
    return new Promise((resolve) => api.close(resolve));
  });
  const appDataRoot = path.join(temp, "profile");
  const store = new ConfigStore(appDataRoot);
  async function importProfile(name, prefix) {
    const file = path.join(temp, name);
    await fs.writeFile(
      file,
      JSON.stringify({
        apiVersion: "v1",
        kind: "Config",
        "current-context": "fixture",
        contexts: [{ name: "fixture", context: { cluster: "fixture", namespace: "shop" } }],
        clusters: [{ name: "fixture", cluster: { server: `http://127.0.0.1:${api.address().port}${prefix}` } }],
      }),
    );
    return store.importCluster(file, name);
  }
  const main = await importProfile("main", "");
  const gateway = await startGateway({
    appDataRoot,
    appVersion: "test",
    sessionToken: "test",
    log() {},
    clusterHelperPath: executable,
    ...runtimeOptions(undefined),
    spawnKubectl() {
      assert.fail("Unexpected CLI read");
    },
  });
  const headers = { "X-KubeDeck-Token": "test" };
  const base = gateway.baseUrl + "/clusters/" + main.id;
  const routes = ["/overview?namespace=!hidden", "/problems", "/search?q=widget", "/resources/pods/shop/widget/related"];
  async function measure(route) {
    phase = "measure " + route;
    calls.length = 0;
    const before = totalBytes();
    const start = performance.now();
    const response = await fetch(base + route, { headers });
    const body = await response.json();
    const bytes = totalBytes() - before;
    t.diagnostic(route + " calls=" + calls.length + " helperHttpBytes=" + bytes + " ms=" + (performance.now() - start).toFixed(1));
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.ok(bytes > 0);
    return body;
  }
  try {
    assert.equal((await fetch(base + "/open", { headers, method: "POST" })).status, 200);
    const overview = await measure(routes[0]);
    assert.deepEqual(
      overview.errors.map((e) => e.resource),
      ["deployments"],
    );
    assert.equal(calls.find((u) => u.pathname.endsWith("/events")).searchParams.get("fieldSelector"), "type=Warning");
    const problems = await measure(routes[1]);
    assert.deepEqual(
      problems.errors.map((e) => e.resource),
      ["deployments"],
    );
    assert.deepEqual(
      calls.map((u) => u.pathname),
      ["/apis/apps/v1/deployments"],
    );
    const search = await measure(routes[2]);
    assert.ok(search.errors.some((e) => e.resource === "services"));
    assert.ok(
      search.items.some((i) => i.resource === "widgets.example.com"),
      JSON.stringify(search),
    );
    assert.equal(calls.find((u) => u.pathname.endsWith("/events")).searchParams.get("fieldSelector"), null);
    const ranked = await measure(routes[2] + "&namespace=first,shop&limit=1&includeCrdInstances=false");
    assert.equal(ranked.items[0].name, "widget");
    assert.ok(!calls.some((u) => u.pathname.endsWith("/widgets")));
    const excluded = await measure(routes[2] + "&namespace=!shop&limit=2");
    assert.ok(!calls.some((u) => u.searchParams.get("watch") === "true"));
    const related = await measure(routes[3]);
    assert.ok(related.errors.some((e) => e.resource === "services"));
    assert.ok(related.items.some((i) => i.name === "web"));
    for (const route of routes) {
      clearAggregateSourceCache(main.id);
      const controller = new AbortController();
      hold = { started: Promise.withResolvers(), closed: [] };
      const rejected = assert.rejects(fetch(base + route, { headers, signal: controller.signal }), { name: "AbortError" });
      await waitFor("upstream start " + route, hold.started.promise);
      controller.abort();
      await waitFor("client cancellation " + route, rejected);
      await delay(50);
      await waitFor("upstream close " + route, Promise.all(hold.closed));
      assert.ok(hold.closed.length <= (route === routes[1] ? 5 : 3));
      hold = null;
    }
    clearAggregateSourceCache(main.id);
    const read = async (route) => {
      phase = "read " + route;
      const response = await fetch(base + route, { headers, signal: AbortSignal.timeout(6000) });
      assert.equal(response.status, 200);
      return response.json();
    };
    const table = await read("/resources/pods?namespace=all");
    assert.equal(table.rawCount, 1);
    const stream = await waitFor("initial watch", watchReady.promise);
    const ws = new WebSocket(base.replace("http:", "ws:") + "/resources/pods/watch-events?namespace=all&token=test", { origin: "http://127.0.0.1:5173" });
    try {
      await once(ws, "open", { signal: AbortSignal.timeout(6000) });
      calls.length = 0;
      const [fromWatch, issues] = await Promise.all([read(routes[0]), read(routes[1])]);
      assert.deepEqual(fromWatch.summary, overview.summary);
      assert.deepEqual(issues.items, problems.items);
      assert.equal((await read("/overview?namespace=shop")).summary.podsTotal, 1);
      assert.equal((await read("/overview?namespace=other")).summary.podsTotal, 0);
      const compareSearch = (actual, control) => {
        assert.deepEqual(actual.items, control.items);
        assert.deepEqual(actual.summary.sources, control.summary.sources);
        assert.deepEqual(actual.errors.map((e) => [e.resource, e.code]).sort(), control.errors.map((e) => [e.resource, e.code]).sort());
      };
      compareSearch(await read(routes[2]), search);
      compareSearch(await read(routes[2] + "&namespace=!shop&limit=2"), excluded);
      const podTable = "/resources/pods?namespace=all&forceRefresh=1";
      assert.equal((await read(podTable)).rawCount, 1);
      const event = once(ws, "message", { signal: AbortSignal.timeout(6000) });
      stream.write(JSON.stringify({ type: "DELETED", object: { ...pod, metadata: { ...pod.metadata, resourceVersion: "11" } } }) + "\n");
      await event;
      assert.equal((await read(podTable)).rawCount, 0);
      assert.equal((await read(routes[1])).summary.sources.pods, 0);
      assert.equal((await read(routes[0])).summary.podsTotal, 0);
      assert.equal((await read(routes[2])).summary.sources.pods, 0);
      assert.ok(!calls.some((u) => u.pathname.startsWith("/api/v1/") && u.pathname.endsWith("/pods")), "panels must not repeat the Pod LIST");
      watchReady = Promise.withResolvers();
      const resync = once(ws, "message", { signal: AbortSignal.timeout(6000) });
      pod.metadata.uid = "replacement";
      stream.end(JSON.stringify({ type: "ERROR", object: { kind: "Status", apiVersion: "v1", status: "Failure", reason: "Expired", code: 410 } }) + "\n");
      await resync;
      const resumed = await waitFor("watch after 410", watchReady.promise);
      assert.deepEqual(
        (await read(podTable)).items.map((row) => row.name),
        ["widget"],
      );
      assert.equal((await read(routes[0])).summary.podsTotal, 1);
      assert.equal((await read(routes[2])).summary.sources.pods, 1);
      denyPods = true;
      const ended = once(ws, "message", { signal: AbortSignal.timeout(6000) });
      resumed.write(JSON.stringify({ type: "ERROR", object: { kind: "Status", apiVersion: "v1", status: "Failure", reason: "Forbidden", code: 403 } }) + "\n");
      assert.equal(JSON.parse(String((await ended)[0])).type, "watch.ended");
      const denied = await read(routes[1]);
      assert.ok(denied.errors.some((error) => error.resource === "pods" && error.code === "FORBIDDEN"));
      assert.equal(denied.summary.sources.pods, 0);
      const deniedSearch = await read(routes[2]);
      assert.ok(deniedSearch.errors.some((error) => error.resource === "pods" && error.code === "FORBIDDEN"));
      assert.ok(!deniedSearch.items.some((row) => row.resource === "pods"));
    } finally {
      ws.terminate();
      denyPods = false;
    }
    assert.equal((await fetch(base + "/disconnect", { headers, method: "POST" })).status, 200);
    denyDiscovery = true;
    assert.equal((await fetch(base + "/open", { headers, method: "POST" })).status, 200);
    const fallback = await measure(routes[3]);
    assert.ok(fallback.items.some((i) => i.name === "web"));
  } finally {
    phase = "close gateway";
    await gateway.close();
  }
});

test("Go bounded Pod downloads and Deployment logs preserve text, selection, partial errors and cancellation", { timeout: 120000 }, async (t) => {
  const { temp, executable } = await buildHelper(t);
  const line = "строка ".repeat(12000);
  const pod = (name) => ({
    kind: "Pod",
    apiVersion: "v1",
    metadata: { name, namespace: "shop", labels: { app: "web", track: "blue" }, annotations: { "kubectl.kubernetes.io/default-container": "side" } },
    spec: { containers: [{ name: "app" }, { name: "side" }] },
    status: { phase: "Running", containerStatuses: [{ name: "app", lastState: { terminated: { exitCode: 1 } } }] },
  });
  const calls = [];
  let hold,
    oversize = false,
    missing = false;
  const api = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const path = url.pathname;
    const send = (data) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(data));
    };
    if (path === "/api") return send({ kind: "APIVersions", apiVersion: "v1", versions: ["v1"] });
    if (path === "/apis") return send({ kind: "APIGroupList", apiVersion: "v1", groups: [] });
    if (path === "/api/v1") return send({ kind: "APIResourceList", apiVersion: "v1", groupVersion: "v1", resources: [{ name: "pods", kind: "Pod", namespaced: true, verbs: ["get", "list"] }] });
    if (path === "/api/v1/namespaces") return send({ kind: "NamespaceList", apiVersion: "v1", items: [] });
    if (path === "/apis/apps/v1/namespaces/shop/deployments/web")
      return send({
        kind: "Deployment",
        apiVersion: "apps/v1",
        metadata: { name: "web", uid: "web-live" },
        spec: {
          selector: missing
            ? {}
            : {
                matchLabels: { app: "web" },
                matchExpressions: [
                  { key: "track", operator: "In", values: ["blue", "green"] },
                  { key: "disabled", operator: "DoesNotExist" },
                ],
              },
        },
      });
    if (path === "/api/v1/namespaces/shop/pods") {
      assert.equal(url.searchParams.get("labelSelector"), "app=web,!disabled,track in (blue,green)");
      return send({ kind: "PodList", apiVersion: "v1", items: ["f", "e", "d", "c", "b", "a"].map(pod) });
    }
    if (path.endsWith("/log")) {
      calls.push(url);
      if (hold) {
        const done = Promise.withResolvers();
        hold.wait.push(done.promise);
        res.once("close", done.resolve);
        if (hold.wait.length === hold.count) hold.ready.resolve();
        return;
      }
      if (path.endsWith("/b/log")) {
        res.statusCode = 403;
        return send({ kind: "Status", apiVersion: "v1", status: "Failure", code: 403, reason: "Forbidden" });
      }
      res.setHeader("Content-Type", "text/plain");
      if (oversize) return res.end("x".repeat(8 * 1024 * 1024 + 1));
      return res.end(url.searchParams.get("container") === "app" ? line + "\nlast\n" : "side\n");
    }
    if (path.startsWith("/api/v1/namespaces/shop/pods/")) return send(pod(path.split("/").at(-1)));
    res.statusCode = 404;
    send({});
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  t.after(() => {
    api.closeAllConnections();
    return new Promise((resolve) => api.close(resolve));
  });
  const appDataRoot = path.join(temp, "profile");
  const file = path.join(temp, "kubeconfig");
  await fs.writeFile(
    file,
    JSON.stringify({
      kind: "Config",
      apiVersion: "v1",
      "current-context": "local",
      contexts: [{ name: "local", context: { cluster: "local", namespace: "shop" } }],
      clusters: [{ name: "local", cluster: { server: "http://127.0.0.1:" + api.address().port } }],
    }),
  );
  const cluster = await new ConfigStore(appDataRoot).importCluster(file, "logs");
  const gateway = await startGateway({
    appDataRoot,
    appVersion: "test",
    sessionToken: "test",
    log() {},
    clusterHelperPath: executable,
    ...runtimeOptions(undefined),
    spawnKubectl() {
      assert.fail("Unexpected CLI read");
    },
  });
  const call = (route, options = {}) => fetch(gateway.baseUrl + "/clusters/" + cluster.id + route, { headers: { "X-KubeDeck-Token": "test" }, ...options });
  const single = "/pods/shop/a/logs",
    group = "/deployments/shop/web/";
  try {
    assert.equal((await call("/open", { method: "POST" })).status, 200);
    const runtime = await migrationRuntime(gateway);
    assert.equal(runtime.podLogsOnce, "go");
    assert.equal(runtime.deploymentLogs, "go");
    assert.equal(runtime.podLogsFollow, "go");
    assert.equal((await (await call(single + "?follow=true")).json()).detail.code, "FOLLOW_LOGS_REQUIRES_STREAM");
    assert.equal(await (await call(single + "?tail=2")).text(), "side\n");
    assert.equal(calls.at(-1).searchParams.get("tailLines"), "2");
    const download = await call(single + "?all=true&previous=true&timestamps=true&container=app");
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), Buffer.from(line + "\nlast\n"));
    const query = calls.at(-1).searchParams;
    assert.ok(!query.has("tailLines") && !query.has("follow"));
    assert.equal(query.get("previous"), "true");
    assert.equal(query.get("timestamps"), "true");
    oversize = true;
    const tooLarge = await call(single + "?container=app");
    assert.equal((await tooLarge.json()).detail.code, "OUTPUT_TOO_LARGE");
    assert.equal((await (await call(single + "?all=true&container=app")).arrayBuffer()).byteLength, 8 * 1024 * 1024 + 1);
    oversize = false;
    missing = true;
    assert.equal((await call(group + "log-targets")).status, 400);
    missing = false;
    for (const op of ["log-targets", "logs"]) {
      const stale = await call(group + op + "?uid=old");
      assert.equal(stale.status, 409);
      assert.equal((await stale.json()).detail.code, "UID_MISMATCH");
    }
    const targets = await (await call(group + "log-targets?uid=web-live")).json();
    assert.deepEqual(targets.containers, ["app", "side"]);
    assert.deepEqual(
      targets.pods.map((p) => p.name),
      ["a", "b", "c", "d", "e", "f"],
    );
    const combined = await (await call(group + "logs?pod=a&all=true")).text();
    const header = "===== pod/a · all containers =====\n";
    assert.equal(combined, header + "[pod/a/app] " + line + "\n[pod/a/app] last\n[pod/a/side] side\n");
    if (process.env.KUBEDECK_COMPARE_KUBECTL) {
      const exec = require("node:util").promisify(require("node:child_process").execFile);
      const cli = await exec(
        process.env.KUBEDECK_COMPARE_KUBECTL,
        ["--kubeconfig", file, "--cache-dir", path.join(temp, "cache"), "logs", "a", "-n", "shop", "--prefix=true", "--tail=-1", "--all-containers=true"],
        { timeout: 10000 },
      );
      assert.ok(combined === header + cli.stdout, "kubectl download differs");
    }
    const partial = await (await call(group + "logs?container=side&prefix=false&previous=true")).text();
    assert.match(partial, /pod\/a · side =====\nside\n===== pod\/b · side =====\n<failed to load logs:/);
    assert.ok(partial.endsWith("===== pod/f · side =====\nside\n"));
    assert.equal(await (await call(group + "logs?pod=none")).text(), "No pods matched deployment/web in namespace shop.");
    for (const [route, count] of [
      [single + "?container=side", 1],
      [group + "logs?container=side", 4],
    ]) {
      hold = { count, ready: Promise.withResolvers(), wait: [] };
      const controller = new AbortController();
      const rejected = assert.rejects(call(route, { signal: controller.signal }), { name: "AbortError" });
      await hold.ready.promise;
      controller.abort();
      await rejected;
      await Promise.all(hold.wait);
      await delay(100);
      assert.equal(hold.wait.length, count);
      hold = null;
    }
  } finally {
    await gateway.close();
  }
});

test("terminal preserves the first output when the helper sends it together with ready", async (t) => {
  const { ClusterHelper } = require("../dist/main/backend/clusterClient/helper");
  const { WebSocketServer } = require("ws");
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  t.after(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
  });
  await once(server, "listening");
  server.on("connection", (peer, request) => {
    peer.once("message", () => {
      request.socket.cork();
      peer.send("ready");
      peer.send(Buffer.from("first prompt"));
      request.socket.uncork();
    });
  });
  const helper = new ClusterHelper("unused");
  helper.connectCluster("demo", __filename);
  helper.clusters.get("demo").registration = Promise.resolve("test");
  helper.running = { token: "test", ready: Promise.resolve({ port: server.address().port, capabilities: ["PodTerminal"] }) };
  const { socket, ready } = await helper.session("demo", "terminal", {});
  t.after(() => socket.terminate());
  assert.equal(ready, "ready");
  const output = once(socket, "message", { signal: AbortSignal.timeout(2000) });
  socket.resume();
  assert.equal((await output)[0].toString(), "first prompt");
});

test("Go exec validates confirmation, separates RBAC and execution failures, and never replays", { timeout: 90000 }, async (t) => {
  const { executable, temp } = await buildHelper(t);
  const { WebSocketServer } = require("ws");
  const sockets = new WebSocketServer({ noServer: true });
  const reviews = [],
    attempts = [];
  let mode = "deny";
  const api = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/v1/namespaces/shop/pods/demo") return res.end(JSON.stringify({ kind: "Pod", apiVersion: "v1", metadata: { name: "demo", uid: "demo-uid" } }));
    if (req.url === "/api/v1/namespaces") return res.end(JSON.stringify({ kind: "NamespaceList", apiVersion: "v1", items: [] }));
    if (req.url !== "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews") {
      res.statusCode = 404;
      return res.end("{}");
    }
    let body = "";
    for await (const part of req) body += part;
    const attrs = JSON.parse(body).spec.resourceAttributes;
    reviews.push(attrs);
    res.end(JSON.stringify({ kind: "SelfSubjectAccessReview", apiVersion: "authorization.k8s.io/v1", status: { allowed: mode !== "deny" } }));
  });
  const waiting = Promise.withResolvers();
  const connected = Promise.withResolvers();
  api.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, "http://localhost");
    attempts.push({ method: req.method, url });
    if (mode === "forbidden") {
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      const send = (stream, body) => ws.send(Buffer.concat([Buffer.from([stream]), Buffer.from(body)]));
      if (url.searchParams.get("tty") === "true") {
        assert.equal(url.searchParams.get("stdin"), "true");
        ws.on("message", (raw) => {
          if (raw[0] === 0 || raw[0] === 4) send(1, raw.subarray(1));
        });
        return;
      }
      if (mode === "wait") {
        waiting.resolve(once(ws, "close"));
        connected.resolve();
        return;
      }
      if (mode === "drop") {
        send(1, "partial");
        ws.terminate();
        return;
      }
      send(1, "hello\n");
      send(2, "notice\n");
      const status =
        mode === "exit"
          ? { status: "Failure", reason: "NonZeroExitCode", details: { causes: [{ reason: "ExitCode", message: "7" }] } }
          : mode === "missing"
            ? { status: "Failure", reason: "InternalError", code: 500, message: "shell not found" }
            : { status: "Success" };
      send(3, JSON.stringify(status));
      ws.close();
    });
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  t.after(() => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    api.closeAllConnections();
    api.close();
  });
  const appDataRoot = path.join(temp, "profile");
  const file = path.join(temp, "kubeconfig");
  await fs.writeFile(
    file,
    JSON.stringify({
      kind: "Config",
      apiVersion: "v1",
      "current-context": "local",
      contexts: [{ name: "local", context: { cluster: "local" } }],
      clusters: [{ name: "local", cluster: { server: "http://127.0.0.1:" + api.address().port } }],
    }),
  );
  const cluster = await new ConfigStore(appDataRoot).importCluster(file, "exec");
  const gateway = await startGateway({
    appDataRoot,
    appVersion: "test",
    sessionToken: "test",
    log() {},
    clusterHelperPath: executable,
    ...runtimeOptions(undefined),
    terminalPtyFactory: null,
    spawnKubectl() {
      assert.fail("Unexpected CLI invocation");
    },
  });
  const headers = { "X-KubeDeck-Token": "test", "Content-Type": "application/json" };
  const call = (route, payload, signal) => fetch(gateway.baseUrl + "/clusters/" + cluster.id + route, { headers, method: "POST", body: JSON.stringify(payload), signal });
  const confirmation = { uid: "demo-uid", clusterId: cluster.id, action: "exec", resource: "pods", namespace: "shop", name: "demo", typedName: "demo" };
  const command = "printf 'private-value & $HOME'";
  const run = (signal) => call("/pods/shop/demo/exec", { command, container: "side", shell: "ash", confirmation }, signal);
  try {
    assert.equal((await call("/open")).status, 200);
    assert.equal((await call("/pods/shop/demo/exec", { command })).status, 400);
    assert.equal(reviews.length, 0);
    const denied = await run();
    assert.equal(denied.status, 403, await denied.text());
    assert.deepEqual(reviews[0], { verb: "create", namespace: "shop", resource: "pods", subresource: "exec" });
    assert.equal(attempts.length, 0);
    const scale = await call("/resources/deployments/shop/demo/action", { action: "scale", replicas: 2, confirmation: { ...confirmation, resource: "deployments", action: "scale" } });
    assert.equal(scale.status, 403, await scale.text());
    assert.deepEqual(reviews.at(-1), { verb: "update", group: "apps", namespace: "shop", resource: "deployments", subresource: "scale" });
    mode = "success";
    const staleExec = await call("/pods/shop/demo/exec", { command, container: "side", shell: "ash", confirmation: { ...confirmation, uid: "old" } });
    assert.equal(staleExec.status, 409, await staleExec.text());
    assert.equal(attempts.length, 0);
    for (const [scenario, code] of [
      ["forbidden", "FORBIDDEN"],
      ["drop", "POD_EXEC_OUTCOME_UNKNOWN"],
      ["missing", "POD_EXEC_FAILED"],
      ["exit", 7],
      ["success", 0],
    ]) {
      mode = scenario;
      const before = attempts.length;
      const response = await run();
      const body = await response.json();
      assert.equal(attempts.length, before + 1);
      const { method, url } = attempts.at(-1);
      assert.equal(method, "GET");
      assert.equal(url.pathname, "/api/v1/namespaces/shop/pods/demo/exec");
      assert.equal(url.searchParams.get("container"), "side");
      assert.deepEqual(url.searchParams.getAll("command"), ["ash", "-lc", command]);
      if (typeof code === "string") {
        assert.equal(body.detail.code, code, JSON.stringify(body));
        continue;
      }
      assert.equal(body.returnCode, code);
      assert.equal(body.ok, code === 0);
      assert.equal(body.stdout, "hello\n");
      assert.equal(body.stderr, "notice\n");
      assert.ok(!body.commandPreview.includes("private-value"));
    }
    const audit = await (await fetch(gateway.baseUrl + "/audit", { headers })).text();
    assert.match(audit, /pod.exec/);
    assert.doesNotMatch(audit, /private-value/);
    mode = "wait";
    const abort = new AbortController();
    const pending = assert.rejects(run(abort.signal), { name: "AbortError" });
    await connected.promise;
    abort.abort();
    await pending;
    await waiting.promise;
    mode = "tty";
    async function terminal() {
      const socket = new WebSocket(gateway.baseUrl.replace("http:", "ws:") + "/clusters/" + cluster.id + "/pods/shop/demo/terminal?uid=demo-uid&token=test&container=side&cols=132&rows=31", {
        origin: "http://127.0.0.1:5173",
      });
      const msgs = [];
      socket.on("message", (raw) => msgs.push(JSON.parse(raw.toString())));
      async function waitFor(text) {
        for (let i = 0; i < 200; i++) {
          if (msgs.some((m) => m.data?.includes(text))) return;
          await delay(20);
        }
        assert.fail(JSON.stringify(msgs));
      }
      await waitFor("connected");
      await waitFor('"Width":132');
      return { socket, waitFor };
    }
    const a = await terminal(),
      b = await terminal();
    a.socket.send(JSON.stringify({ type: "resize", cols: 110, rows: 42 }));
    await a.waitFor('"Height":42');
    a.socket.close();
    await once(a.socket, "close");
    b.socket.send(JSON.stringify({ type: "input", data: "Привет\n\u0003" }));
    await b.waitFor("Привет\n\u0003");
    b.socket.close();
    await once(b.socket, "close");
  } finally {
    await gateway.close();
  }
});

test("Go Secret updates, YAML and action batches use one writer and preserve partial results", { timeout: 90000 }, async (t) => {
  const { executable, temp } = await buildHelper(t);
  const writes = [];
  let conflict = false,
    drop = false;
  const secret = { kind: "Secret", apiVersion: "v1", metadata: { name: "demo", namespace: "shop", uid: "secret-1", resourceVersion: "5", labels: { test: "kept" } }, data: { a: "YWJj", b: "AP8=" } };
  const node = { apiVersion: "v1", kind: "Node", metadata: { name: "worker", uid: "worker-1", resourceVersion: "opaque.1" }, spec: { unschedulable: false } };
  let behavior = "ok",
    nodeReads = 0;
  const patches = [];
  const heldNode = Promise.withResolvers(),
    cancelledNode = Promise.withResolvers();
  const api = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    const send = (value) => res.end(JSON.stringify(value));
    if (req.url === "/api/v1/namespaces") return send({ kind: "NamespaceList", apiVersion: "v1", items: [] });
    if (req.url.includes("selfsubjectaccessreviews")) return send({ kind: "SelfSubjectAccessReview", apiVersion: "authorization.k8s.io/v1", status: { allowed: behavior !== "rbac" } });
    if (req.url === "/api/v1/nodes/good") return send({ ...node, metadata: { ...node.metadata, name: "good", uid: "uid-good" }, spec: { unschedulable: req.method === "PATCH" } });
    if (req.url === "/api/v1/nodes/worker") {
      if (req.method === "GET") {
        nodeReads++;
        if (behavior === "hold") {
          res.once("close", cancelledNode.resolve);
          heldNode.resolve();
          return;
        }
        return send(node);
      }
      assert.equal(req.method, "PATCH");
      assert.equal(req.headers["content-type"], "application/merge-patch+json");
      let body = "";
      for await (const chunk of req) body += chunk;
      patches.push(JSON.parse(body));
      if (behavior === "conflict" || behavior === "forbidden") {
        res.statusCode = behavior === "conflict" ? 409 : 403;
        return send({ kind: "Status", apiVersion: "v1", status: "Failure", code: res.statusCode, reason: behavior === "conflict" ? "Conflict" : "Forbidden", message: "private-marker" });
      }
      node.spec.unschedulable = patches.at(-1).spec.unschedulable;
      if (behavior === "drop") {
        res.destroy();
        return;
      }
      return send(node);
    }
    if (req.url === "/api/v1/namespaces/shop/secrets/demo") {
      if (req.method === "GET") return send(secret);
      let body = "";
      for await (const chunk of req) body += chunk;
      writes.push(JSON.parse(body));
      if (drop) {
        res.destroy();
        return;
      }
      if (conflict) {
        res.statusCode = 409;
        return send({ message: "private-marker" });
      }
      return send(secret);
    }
    res.statusCode = 404;
    send({});
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  t.after(() => {
    api.closeAllConnections();
    api.close();
  });
  const appDataRoot = path.join(temp, "profile");
  const file = path.join(temp, "kubeconfig");
  await fs.writeFile(
    file,
    JSON.stringify({
      kind: "Config",
      apiVersion: "v1",
      "current-context": "local",
      contexts: [{ name: "local", context: { cluster: "local" } }],
      clusters: [{ name: "local", cluster: { server: "http://127.0.0.1:" + api.address().port } }],
    }),
  );
  const store = new ConfigStore(appDataRoot);
  const cluster = await store.importCluster(file, "write");
  const config = store.load();
  const src = path.join(temp, "write.go"),
    cli = path.join(temp, process.platform === "win32" ? "write.exe" : "write");
  await fs.writeFile(
    src,
    String.raw`package main
 import("os";"io";"fmt";"strings";"slices")
 func main(){
 args:=os.Args[4:]
 file,_:=os.OpenFile(os.Args[0]+".calls",os.O_APPEND|os.O_CREATE|os.O_WRONLY,0600)
 fmt.Fprintln(file,strings.Join(args," "));file.Close()
 if args[0]=="replace"{
 data,_:=io.ReadAll(os.Stdin)
 if slices.Contains(args,"--dry-run=server"){os.Stdout.Write(data);return}
 if !strings.Contains(string(data),"name: demo"){os.Exit(1)}
 fmt.Print("configmap/demo configured");return
 }
 if args[0]=="get" && strings.Contains(args[len(args)-1],"unschedulable"){fmt.Print("uid-"+args[2]+"|true");return}
 if args[0]=="get" && args[1]=="pods" && slices.Contains(args,"-A"){fmt.Print("{\"items\":[]}");return}
 if args[0]=="get" && strings.Contains(args[len(args)-1],"resourceVersion"){
 uid:="uid-"+args[2];if args[2]=="worker"{uid="worker-1"};if args[2]=="demo"{uid="config-uid"}
 fmt.Print(uid+"|17|");return
 }
 if args[0]=="get"{if args[1]=="pods"{fmt.Print("pods/lost");return};fmt.Print("config-uid");return}
 if args[0]=="delete"{
 data,_:=io.ReadAll(os.Stdin)
 if args[1]!="--raw"||!strings.Contains(string(data),"uid-"+args[2][strings.LastIndex(args[2],"/")+1:]){os.Exit(2)}
 if strings.HasSuffix(args[2],"/demo"){fmt.Print("ok");return}
 fmt.Fprintln(os.Stderr,"unexpected EOF");os.Exit(1)
 }
 if args[0]=="patch"&&slices.Contains(args,"bad"){
 fmt.Println("node/good cordoned");fmt.Fprintln(os.Stderr,"node \"bad\" not found");os.Exit(1)
 }
 fmt.Print("ok")
 }`,
  );
  execFileSync("go", ["build", "-o", cli, src], { cwd: temp });
  config.settings.kubectlPath = cli;
  store.save(config, false);
  const logs = [];
  const gateway = await startGateway({
    appDataRoot,
    appVersion: "test",
    sessionToken: "test",
    log: (s) => logs.push(s),
    clusterHelperPath: executable,
    ...runtimeOptions(undefined),
    spawnKubectl() {
      assert.fail("Unexpected CLI invocation");
    },
  });
  const headers = { "X-KubeDeck-Token": "test", "Content-Type": "application/json" };
  const call = (route, payload, method = "POST") => fetch(gateway.baseUrl + "/clusters/" + cluster.id + route, { headers, method, body: JSON.stringify(payload) });
  try {
    assert.equal((await call("/open")).status, 200);
    const schedule = (action, signal) =>
      fetch(gateway.baseUrl + "/clusters/" + cluster.id + "/resources/nodes/_cluster/worker/action", {
        method: "POST",
        headers,
        signal,
        body: JSON.stringify({ action, confirmation: { clusterId: cluster.id, resource: "nodes", namespace: "_cluster", name: "worker", uid: "worker-1", action } }),
      });
    assert.equal((await call("/resources/nodes/_cluster/worker/action", { action: "cordon" })).status, 400);
    behavior = "rbac";
    assert.equal((await schedule("cordon")).status, 403);
    behavior = "ok";
    assert.equal(nodeReads, 0);
    assert.equal(await (await schedule("cordon")).text(), "node/worker cordoned\n");
    assert.deepEqual(patches, [{ metadata: { uid: "worker-1", resourceVersion: "opaque.1" }, spec: { unschedulable: true } }]);
    config.settings.kubectlPath = path.join(temp, "absent");
    store.save(config, false);
    assert.equal(await (await schedule("cordon")).text(), "node/worker already cordoned\n");
    assert.equal(patches.length, 1);
    behavior = "conflict";
    assert.equal((await schedule("uncordon")).status, 409);
    behavior = "forbidden";
    assert.equal((await (await schedule("uncordon")).json()).detail.code, "FORBIDDEN");
    behavior = "drop";
    const before = nodeReads;
    const lost = await (await schedule("uncordon")).json();
    assert.equal(lost.detail.code, "WRITE_OUTCOME_UNKNOWN");
    assert.match(lost.detail.message, /uncordoned/);
    assert.equal(nodeReads, before + 2);
    assert.equal(patches.length, 4);
    behavior = "hold";
    const cancel = new AbortController();
    const request = assert.rejects(schedule("cordon", cancel.signal), { name: "AbortError" });
    await heldNode.promise;
    cancel.abort();
    await Promise.all([request, cancelledNode.promise]);
    assert.equal(patches.length, 4);
    behavior = "ok";
    assert.equal(await (await schedule("cordon")).text(), "node/worker cordoned\n");
    assert.equal(await (await schedule("uncordon")).text(), "node/worker uncordoned\n");
    const targets = [
      { name: "absent", uid: "absent-1", namespace: "_cluster" },
      { name: "worker", uid: "worker-1", namespace: "_cluster" },
    ];
    const bulk = await call("/resources/nodes/bulk-action", { action: "cordon", targets, confirmation: { clusterId: cluster.id, resource: "nodes", action: "cordon", targets } });
    assert.deepEqual(
      (await bulk.json()).results.map((r) => [r.name, r.ok]),
      [
        ["absent", false],
        ["worker", true],
      ],
    );
    assert.equal(patches.length, 7);
    const secretYaml = await call("/resources/secrets/shop/demo/yaml", undefined, "GET");
    assert.deepEqual(require("yaml").parse(await secretYaml.text()), secret);
    config.settings.kubectlPath = cli;
    config.settings.directApi = false;
    store.save(config, false);
    assert.equal(await (await schedule("cordon")).text(), "ok");
    config.settings.directApi = true;
    store.save(config, false);
    const base = "/secrets/shop/demo/";
    const keys = await (await call(base + "keys", undefined, "GET")).json();
    assert.equal(keys.keys.length, 2);
    assert.equal(keys.keys[1].binary, true);
    assert.equal((await (await call(base + "reveal", { key: "a", uid: keys.uid, resourceVersion: keys.resourceVersion })).json()).value, "abc");
    const update = (body = { key: "a", value: "private-marker" }) => call(base + "update", { uid: keys.uid, resourceVersion: keys.resourceVersion, ...body });
    assert.equal(keys.uid, "secret-1");
    assert.equal(keys.resourceVersion, "5");
    for (const changed of [{ uid: "old" }, { resourceVersion: "4" }]) {
      assert.equal((await call(base + "reveal", { key: "a", uid: keys.uid, resourceVersion: keys.resourceVersion, ...changed })).status, 409);
      assert.equal((await update({ key: "a", encoded: "AQI=", ...changed })).status, 409);
    }
    assert.equal(writes.length, 0);
    assert.equal((await update({ key: "a", encoded: "AQI=" })).status, 200);
    assert.deepEqual(writes[0], { ...secret, data: { a: "AQI=", b: "AP8=" } });
    secret.immutable = true;
    assert.equal((await update()).status, 409);
    secret.immutable = false;
    assert.equal((await update({ key: "missing", value: "x" })).status, 404);
    secret.metadata.resourceVersion = "";
    assert.equal((await update()).status, 409);
    secret.metadata.resourceVersion = "6";
    assert.equal((await update()).status, 409);
    keys.resourceVersion = "6";
    conflict = true;
    const denied = await update();
    assert.equal(denied.status, 409);
    assert.doesNotMatch(await denied.text(), /private-marker/);
    conflict = false;
    drop = true;
    assert.equal((await update()).status, 502);
    assert.equal(writes.length, 3);
    const yaml = 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: demo\n  uid: config-uid\n  resourceVersion: "17"\n  namespace: shop\n';
    assert.equal(await (await call("/yaml/dry-run", { yaml })).text(), yaml);
    const confirmation = { uid: "config-uid", clusterId: cluster.id, resource: "yaml", kind: "ConfigMap", apiVersion: "v1", name: "demo", typedName: "demo", namespace: "shop", action: "apply" };
    assert.equal((await call("/yaml/apply", { yaml }, "PUT")).status, 400);
    assert.equal(await (await call("/yaml/apply", { yaml, confirmation }, "PUT")).text(), "configmap/demo configured");
    assert.equal((await call("/resources/deployments/shop/demo/action", { action: "scale", replicas: 0, confirmation: { ...confirmation, resource: "deployments", action: "scale" } })).status, 200);
    for (const [action, resource, namespace, names] of [
      ["delete", "pods", "shop", ["demo", "lost"]],
      ["drain", "nodes", "_cluster", ["good", "bad"]],
    ]) {
      const targets = names.map((name) => ({ name, namespace, uid: "uid-" + name }));
      const result = await (await call("/resources/" + resource + "/bulk-action", { action, targets, confirmation: { clusterId: cluster.id, action, resource, targets } })).json();
      assert.deepEqual(
        result.results?.map((i) => i.ok),
        [true, false],
        JSON.stringify(result),
      );
      if (action === "delete") assert.equal(result.results[1].error.code, "WRITE_OUTCOME_UNKNOWN");
    }
    const calls = (await fs.readFile(cli + ".calls", "utf8")).trim().split(/\r?\n/);
    assert.equal(calls.filter((s) => s.startsWith("delete")).length, 2);
    assert.equal(calls.filter((s) => s.startsWith("get pods lost ")).length, 1);
    assert.equal(calls.filter((s) => s.startsWith("patch nodes worker ")).length, 1);
    assert.ok(calls.includes("scale deployments/demo --replicas=0 -n shop --resource-version=17"));
    const inventories = calls.filter((s) => s.includes("--field-selector=spec.nodeName="));
    const inventory = (name) => "get pods -A --field-selector=spec.nodeName=" + name + " -o json";
    assert.deepEqual(inventories.slice(0, 2).sort(), [inventory("bad"), inventory("good")]);
    assert.deepEqual(inventories.slice(2), [inventory("good")]);
    const audit = await (await fetch(gateway.baseUrl + "/audit", { headers })).text();
    assert.match(audit, /resource.uncordon/);
    assert.doesNotMatch(audit + logs.join(""), /private-marker|cHJpdmF0ZS1tYXJrZXI=|YWJj|AP8=/);
  } finally {
    await gateway.close();
  }
});

test("Pod deltas require the same base and preserve full snapshot ordering and replacement owners", () => {
  const { mergeWatchSnapshot } = require("../dist/main/backend/clusterClient/watchSnapshot");
  const pod = (name, uid) => ({ metadata: { namespace: "shop", name, uid, ownerReferences: [{ kind: "ReplicaSet", name: uid }] } });
  const list = { kind: "PodList", apiVersion: "v1", revision: "1", items: [pod("b", "old"), pod("c", "gone")] };
  const { base } = mergeWatchSnapshot(list);
  const change = { ...list, revision: "5", baseRevision: "1", items: [pod("b", "new"), pod("a", "first")], removed: ["shop/c"] };
  assert.deepEqual(mergeWatchSnapshot(change, base).snapshot, mergeWatchSnapshot({ ...list, items: [pod("a", "first"), pod("b", "new")] }).snapshot);
  assert.equal(mergeWatchSnapshot({ ...change, baseRevision: "2" }, base), null);
  assert.equal(mergeWatchSnapshot({ ...change, removed: ["shop/b"] }, base), null);
  assert.deepEqual(
    base.ordered.map((item) => item.metadata.uid),
    ["old", "gone"],
  );
});

test("Deployment, Service and Node deltas match complete tables and isolate a stalled cluster", { timeout: 120000 }, async (t) => {
  // Node runs after hooks in registration order. Stop the process before
  // buildHelper removes its executable, which Windows locks while running.
  let gateway;
  t.after(() => gateway?.close());
  const { executable, temp } = await buildHelper(t);
  const { applyTableParts } = require("../dist/shared/tableRows");
  const { ClusterHelper } = require("../dist/main/backend/clusterClient/helper");
  const frames = [];
  const readItems = ClusterHelper.prototype.readItems;
  t.mock.method(ClusterHelper.prototype, "readItems", async function (...args) {
    const data = await readItems.apply(this, args);
    if (data.revision) frames.push(data);
    return data;
  });
  const definitions = [
    { resource: "deployments", kind: "Deployment", version: "apps/v1", path: "/apis/apps/v1/deployments", field: "ready", expected: "2/2" },
    { resource: "services", kind: "Service", version: "v1", path: "/api/v1/services", field: "clusterIp", expected: "10.0.0.5" },
    { resource: "nodes", kind: "Node", version: "v1", path: "/api/v1/nodes", field: "status", expected: "Ready" },
  ];
  const discovery = (version) => ({
    kind: "APIResourceList",
    apiVersion: "v1",
    groupVersion: version,
    resources: definitions.filter((d) => d.version === version).map((d) => ({ kind: d.kind, name: d.resource, namespaced: d.resource !== "nodes", verbs: ["get", "list", "watch"] })),
  });
  const apps = { groupVersion: "apps/v1", version: "v1" };
  const fixtures = {
    "/api": { kind: "APIVersions", apiVersion: "v1", versions: ["v1"] },
    "/apis": { kind: "APIGroupList", apiVersion: "v1", groups: [{ name: "apps", versions: [apps], preferredVersion: apps }] },
    "/apis/apps/v1": discovery("apps/v1"),
    "/api/v1": discovery("v1"),
    "/api/v1/namespaces": { apiVersion: "v1", kind: "NamespaceList", items: [] },
    "/apis/metrics.k8s.io/v1beta1/nodes": { apiVersion: "metrics.k8s.io/v1beta1", kind: "NodeMetricsList", items: [{ metadata: { name: "obj-00" }, usage: { cpu: "1", memory: "1Gi" } }] },
  };
  const streams = new Map(),
    lists = new Map();
  const make = (d, i, changed = false) => ({
    kind: d.kind,
    apiVersion: d.version,
    metadata: { uid: d.resource + i, name: "obj-" + String(i).padStart(2, "0"), ...(d.resource === "nodes" ? {} : { namespace: "shop" }), resourceVersion: changed ? "2" : "1" },
    spec:
      d.resource === "deployments"
        ? { replicas: 2 }
        : d.resource === "services"
          ? { type: "ClusterIP", clusterIP: changed ? "10.0.0.5" : "10.0.0.4", ports: [{ port: 80, targetPort: changed ? 8081 : 8080 }], externalIPs: [changed ? "10.0.0.7" : "10.0.0.6"] }
          : {},
    status:
      d.resource === "deployments"
        ? { readyReplicas: changed ? 2 : 1, conditions: [{ type: "Available", status: changed ? "True" : "False", reason: changed ? "ReadyNow" : "Waiting" }] }
        : d.resource === "nodes"
          ? { allocatable: { cpu: "2", memory: "2Gi" }, conditions: [{ type: "Ready", status: changed ? "True" : "False" }] }
          : {},
  });
  const held = Promise.withResolvers();
  const api = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const route = url.pathname.replace(/^\/slow/, "");
    res.setHeader("Content-Type", "application/json");
    if (route === "/api/v1/nodes/obj-00/proxy/stats/summary") return res.end(JSON.stringify({ node: { fs: { usedBytes: 4, availableBytes: 6, capacityBytes: 10 } } }));
    if (fixtures[route]) return res.end(JSON.stringify(fixtures[route]));
    const d = definitions.find((d) => d.path === route);
    if (!d) return res.writeHead(404).end();
    if (url.pathname.startsWith("/slow/")) {
      held.resolve({ closed: once(res, "close") });
      return;
    }
    if (url.searchParams.get("watch") === "true") {
      res.flushHeaders();
      streams.get(d.resource).resolve(res);
      return;
    }
    lists.set(d.resource, (lists.get(d.resource) ?? 0) + 1);
    res.end(JSON.stringify({ kind: d.kind + "List", apiVersion: d.version, metadata: { resourceVersion: "1" }, items: Array.from({ length: 30 }, (_, i) => make(d, i)) }));
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  t.after(() => {
    api.closeAllConnections();
    api.close();
  });
  const appDataRoot = path.join(temp, "tables");
  const store = new ConfigStore(appDataRoot);
  async function profile(name, suffix) {
    const file = path.join(temp, name + ".json");
    await fs.writeFile(
      file,
      JSON.stringify({
        kind: "Config",
        apiVersion: "v1",
        "current-context": "local",
        contexts: [{ name: "local", context: { cluster: "local" } }],
        clusters: [{ name: "local", cluster: { server: "http://127.0.0.1:" + api.address().port + suffix } }],
      }),
    );
    return store.importCluster(file, name);
  }
  const fast = await profile("fast", ""),
    slow = await profile("slow", "/slow");
  gateway = await startGateway({ appDataRoot, appVersion: "test", sessionToken: "test", log() {}, clusterHelperPath: executable, ...runtimeOptions("go") });
  const base = (id) => gateway.baseUrl + "/clusters/" + id;
  const call = (cluster, route, method = "GET") => fetch(base(cluster.id) + route, { method, headers: { "X-KubeDeck-Token": "test" }, signal: AbortSignal.timeout(15000) });
  for (const cluster of [slow, fast]) assert.equal((await call(cluster, "/open", "POST")).status, 200);
  let settled = false;
  const blocked = call(slow, "/resources/deployments?namespace=all").then(
    (res) => {
      settled = true;
      return res.status;
    },
    () => 0,
  );
  const { closed } = await held.promise;
  for (const d of definitions) {
    const namespace = d.resource === "nodes" ? "_cluster" : "all";
    const route = "/resources/" + d.resource;
    const table = route + "?namespace=" + namespace + "&forceRefresh=1";
    const socket = new WebSocket(base(fast.id).replace("http:", "ws:") + route + "/watch-events?namespace=" + namespace + "&token=test", { origin: "http://127.0.0.1:5173" });
    try {
      await once(socket, "open", { signal: AbortSignal.timeout(5000) });
      streams.set(d.resource, Promise.withResolvers());
      const full = await (await call(fast, table + "&tableRows=1")).json();
      assert.equal(full.items?.length, 30, JSON.stringify(full.detail));
      assert.equal(frames.at(-1)?.items.length, 30);
      const stream = await streams.get(d.resource).promise;
      const status = async (path) => (await fetch(gateway.baseUrl + path, { headers: { "X-KubeDeck-Token": "test" } })).json();
      const stats = async () => (await status("/resource-cache/status")).tables.find((row) => row.resource === d.resource && row.clusterId === fast.id);
      assert.equal((await stats()).lastRows, 30);
      let current = full;
      for (const type of ["MODIFIED", "DELETED"]) {
        const event = once(socket, "message", { signal: AbortSignal.timeout(5000) });
        stream.write(JSON.stringify({ type, object: make(d, 0, true) }) + "\n");
        await event;
        const delta = await (await call(fast, table + "&tableRows=1&since=" + current.revision)).json();
        assert.equal((await stats()).lastRows, type === "MODIFIED" ? 1 : 0);
        const info = (await status("/watches/status")).watches.find((w) => w.resource === d.resource && w.clusterId === fast.id);
        assert.equal(info.subscribers, 1);
        assert.equal(info.snapshot.full, 1);
        assert.ok(info.snapshot.deltas >= 1);
        assert.ok(info.snapshot.bytes > 0);
        assert.ok(info.snapshot.ageSeconds >= 0);
        const frame = frames.at(-1);
        assert.ok(frame.baseRevision);
        assert.equal(frame.items.length, type === "MODIFIED" ? 1 : 0);
        if (type === "DELETED") assert.deepEqual(frame.removed, [(d.resource === "nodes" ? "" : "shop") + "/obj-00"]);
        const items = applyTableParts(current, delta);
        assert.ok(items);
        assert.equal(items.length, type === "MODIFIED" ? 30 : 29);
        assert.equal(items.at(-1), current.items.at(-1));
        if (type === "MODIFIED") {
          assert.equal(items[0][d.field], d.expected);
          if (d.resource === "nodes") assert.equal(items[0].cpuUsagePercentValue, 50);
          if (d.resource === "deployments") assert.match(items[0].workloadConditionsText, /ReadyNow/);
          if (d.resource === "services") {
            assert.match(items[0].ports, /8081/);
            assert.deepEqual(items[0].externalIps, ["10.0.0.7"]);
          }
        }
        const control = await (await call(fast, table)).json();
        assert.deepEqual(items, control.items);
        const sent = Buffer.byteLength(JSON.stringify(delta));
        const fullBytes = Buffer.byteLength(JSON.stringify(control));
        assert.ok(sent < fullBytes);
        t.diagnostic(d.resource + " " + type + " bytes " + sent + " / " + fullBytes);
        current = { scope: delta.scope, revision: delta.revision, items };
        if (d.resource === "nodes" && type === "MODIFIED") {
          fixtures["/apis/metrics.k8s.io/v1beta1/nodes"].items[0].usage.cpu = "500m";
          const metricDelta = await (await call(fast, table + "&tableRows=1&since=" + current.revision)).json();
          const measured = applyTableParts(current, metricDelta);
          assert.equal((await stats()).lastRows, 0);
          assert.equal(measured[0].cpuUsagePercentValue, 25);
          assert.equal(current.items[0].cpuUsagePercentValue, 50);
          assert.equal(measured[1], items[1]);
          assert.equal((await (await call(fast, route + "/_cluster/obj-00/metrics")).json()).diskUsagePercent, 40);
          current = { scope: metricDelta.scope, revision: metricDelta.revision, items: measured };
        }
      }
      assert.equal((await stats()).fallbackLists, 0);
      assert.equal(lists.get(d.resource), 1);
    } finally {
      socket.terminate();
    }
  }
  // All three watches are warm. A search before the next type starts
  // would legitimately need a separate LIST for that type.
  const search = await (await call(fast, "/search?q=obj-01&limit=5")).json();
  for (const d of definitions) {
    assert.ok(
      search.items.some((item) => item.resource === d.resource && item.name === "obj-01"),
      JSON.stringify(search.errors),
    );
    assert.equal(lists.get(d.resource), 1, d.resource);
  }
  assert.equal(settled, false);
  assert.equal((await call(slow, "/disconnect", "POST")).status, 200);
  await closed;
  assert.equal(await Promise.race([blocked, delay(3000, 0, { ref: false })]), 409);
  assert.equal((await call(fast, "/disconnect", "POST")).status, 200);
});

test("two Pod snapshot readers share a request, leave independently and respect watch and connection changes", async (t) => {
  const { ClusterHelper } = require("../dist/main/backend/clusterClient/helper");
  const helper = new ClusterHelper("unused");
  helper.connectCluster("one", "profile-a");
  const notices = new PassThrough();
  const reads = [];
  helper.openClusterRequest = async (cluster, _, route, query, caller) => {
    const signal = AbortSignal.any([caller, helper.clusterSignal(cluster)]);
    if (route === "/watch") return { response: notices, signal };
    const gate = Promise.withResolvers();
    reads.push({ signal, gate, query });
    signal.addEventListener("abort", () => gate.reject(signal.reason), { once: true });
    return { response: await gate.promise, signal };
  };
  helper.readItems = async (data) => data;
  const change = Promise.withResolvers();
  const watch = await helper.startObjectWatch("one", "pods", "all", { changed: change.resolve, failed: assert.fail });
  t.after(() => {
    watch.stop();
    notices.destroy();
  });
  const a = new AbortController();
  const first = watch.snapshotAsync(undefined, a.signal);
  const second = watch.snapshotAsync();
  assert.equal(reads.length, 1);
  a.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.equal(reads[0].signal.aborted, false);
  const initial = { kind: "PodList", apiVersion: "v1", revision: "a", tableSnapshotBytes: 1200, items: [{ metadata: { name: "x", namespace: "blue", uid: "1" } }] };
  reads[0].gate.resolve(initial);
  const base = await second;
  const unchanged = watch.snapshotAsync();
  assert.equal(reads[1].query.get("since"), "a");
  reads[1].gate.resolve({ ...initial, baseRevision: "a", items: [] });
  assert.equal((await unchanged).items, base.items);
  const last = new AbortController();
  const leaving = watch.snapshotAsync("blue", last.signal);
  const old = watch.snapshotAsync();
  assert.equal(reads.length, 4);
  last.abort();
  await assert.rejects(leaving, { name: "AbortError" });
  assert.equal(reads[2].signal.aborted, true);
  notices.write(JSON.stringify({ type: "DELETED", namespace: "blue", name: "x" }) + "\n");
  await change.promise;
  const fresh = watch.snapshotAsync();
  assert.equal(reads.length, 5);
  reads[4].gate.resolve({ ...initial, revision: "b", baseRevision: "a", removed: ["blue/x"], items: [] });
  assert.deepEqual((await fresh).items, []);
  reads[3].gate.resolve({ ...initial, baseRevision: "a", items: [] });
  await old;
  const pending = watch.snapshotAsync();
  assert.equal(reads[5].query.get("since"), "b");
  helper.connectCluster("one", "profile-b");
  assert.equal(await pending, null);
  assert.equal(watch.synced, false);
  assert.equal(await watch.snapshotAsync(), null);
});

test("ordered journal merge matches full reads for inserts, updates and removals across namespaces", () => {
  const { mergeWatchSnapshot } = require("../dist/main/backend/clusterClient/watchSnapshot");
  const list = { kind: "PodList", apiVersion: "v1" };
  const live = new Map();
  let base;
  for (let frame = 0; frame < 80; frame++) {
    const items = [],
      removed = [];
    for (let j = 0; j < 7; j++) {
      const id = (frame * 11 + j * 3) % 37;
      const name = "p" + (id % 13),
        namespace = "ns" + Math.floor(id / 13);
      const key = namespace + "/" + name;
      if ((frame + j) % 4 === 0 && base) {
        live.delete(key);
        removed.push(key);
      } else {
        const pod = { metadata: { name, namespace, uid: String(frame) + "-" + id } };
        live.set(key, pod);
        items.push(pod);
      }
    }
    const merged = mergeWatchSnapshot({ ...list, revision: String(frame), baseRevision: base?.revision, items, removed }, base);
    const expected = [...live.keys()].sort().map((k) => live.get(k));
    assert.deepEqual(merged.snapshot.items, expected);
    assert.equal(merged.snapshot.items, merged.base.ordered);
    for (let j = 0; j < expected.length; j++) assert.equal(merged.snapshot.items[j], expected[j]);
    base = merged.base;
  }
});
