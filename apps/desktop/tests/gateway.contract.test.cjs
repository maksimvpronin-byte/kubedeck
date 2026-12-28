const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { startGateway } = require("../dist/main/backend/gateway.js");
const { createKubectlCommand, kubectlEnvironment, clearKubectlEnvironmentCache } = require("../dist/main/backend/kubectl/command.js");
const { KubectlRunner } = require("../dist/main/backend/kubectl/runner.js");
const { ConfigStore } = require("../dist/main/backend/config/configStore.js");
const { AuditStore } = require("../dist/main/backend/audit/auditStore.js");
const { appendRotatingLog, MAX_LOG_FILE_BYTES, previousLogPath } = require("../dist/main/logRotation.js");

const TOKEN = "gateway-contract-test-token";

test("editing or removing a profile cannot replace a second profile's shared kubeconfig", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-shared-config-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source.yaml");
  fs.writeFileSync(source, "apiVersion: v1\n");
  const store = new ConfigStore(root);
  const first = store.importCluster(source, "first");
  const config = store.load();
  config.clusters.push({ ...first, id: "second", displayName: "second" });
  store.save(config);
  const original = store.readKubeconfig(first.id);
  assert.throws(() => store.writeKubeconfig(first.id, "kind: Config\n", original.revision), { code: "KUBECONFIG_NOT_EDITABLE" });
  assert.equal(original.editable, false);
  assert.equal(store.removeCluster(first.id).removedManagedFile, false);
  const remaining = new ConfigStore(root).readKubeconfig("second");
  assert.equal(remaining.content, original.content);
  assert.equal(remaining.editable, true);
});

test("a shared kubeconfig backup survives profile edits and removal", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-shared-backup-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source.yaml");
  fs.writeFileSync(source, "apiVersion: v1\n");
  const store = new ConfigStore(root);
  const first = store.importCluster(source, "first");
  const backup = first.kubeconfigPath + ".bak";
  fs.writeFileSync(backup, "kind: Config\n");
  const config = store.load();
  config.clusters.push({ ...first, id: "second", displayName: "second", kubeconfigPath: backup });
  store.save(config);
  assert.equal(store.readKubeconfig(first.id).editable, false);
  assert.equal(store.removeCluster(first.id).removedManagedFile, true);
  assert.equal(store.readKubeconfig("second").content, "kind: Config\n");
});

test("cluster removal stays successful when its managed kubeconfig cannot be unlinked", (t) => {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-remove-cluster-"));
  const source = path.join(appDataRoot, "source.yaml");
  fs.writeFileSync(source, "apiVersion: v1\n", "utf8");
  t.after(() => fs.rmSync(appDataRoot, { recursive: true, force: true }));

  const store = new ConfigStore(appDataRoot);
  const cluster = store.importCluster(source, "test");
  const originalUnlink = fs.unlinkSync;
  fs.unlinkSync = (target) => {
    if (target === cluster.kubeconfigPath) {
      const error = new Error("busy");
      error.code = "EBUSY";
      throw error;
    }
    return originalUnlink(target);
  };
  t.after(() => {
    fs.unlinkSync = originalUnlink;
  });

  const result = store.removeCluster(cluster.id);
  assert.equal(result.removedManagedFile, false);
  assert.deepEqual(store.listClusters(), []);
  assert.equal(fs.existsSync(cluster.kubeconfigPath), true);
});

test("custom cluster rail labels survive reloads and can be reset", (t) => {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-rail-label-"));
  t.after(() => fs.rmSync(appDataRoot, { recursive: true, force: true }));
  const source = path.join(appDataRoot, "source.yaml");
  fs.writeFileSync(source, "apiVersion: v1\n", "utf8");
  const store = new ConfigStore(appDataRoot);
  const cluster = store.importCluster(source, "Colima Local");
  assert.equal(store.renameCluster(cluster.id, "Colima Local", "c-o-l").railLabel, "COL");
  assert.equal(store.listClusters()[0].railLabel, "COL");
  store.renameCluster(cluster.id, "Colima");
  assert.equal(store.listClusters()[0].railLabel, "COL");
  store.renameCluster(cluster.id, "Colima", "");
  assert.equal(store.listClusters()[0].railLabel, undefined);
  assert.equal(store.listClusters()[0].kubeconfigPath, cluster.kubeconfigPath);
});

test("interrupted config recovery keeps the last profile across restart and the next save", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-interrupted-recovery-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source.yaml");
  fs.writeFileSync(source, "apiVersion: v1\n");
  const store = new ConfigStore(root);
  const cluster = store.importCluster(source, "production");
  store.save(store.load());
  const backup = path.join(root, "config.backup.json");
  fs.writeFileSync(store.paths.config, "{broken");
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (to === store.paths.config) throw new Error("interrupted replacement");
    return rename(from, to);
  };
  try {
    assert.throws(() => store.load(), /interrupted replacement/);
  } finally {
    fs.renameSync = rename;
  }
  assert.equal(fs.readFileSync(store.paths.config, "utf8"), "{broken");
  // Simulate an earlier release stopping after removing the damaged primary.
  fs.unlinkSync(store.paths.config);
  const restarted = new ConfigStore(root);
  restarted.save(restarted.load());
  assert.equal(JSON.parse(fs.readFileSync(backup, "utf8")).clusters[0]?.id, cluster.id);
  assert.equal(new ConfigStore(root).getCluster(cluster.id).displayName, "production");
});

test("config recovery uses a valid backup and preserves files on access errors", (t) => {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-config-recovery-"));
  const source = path.join(appDataRoot, "source.yaml");
  fs.writeFileSync(source, "apiVersion: v1\n", "utf8");
  t.after(() => fs.rmSync(appDataRoot, { recursive: true, force: true }));

  const store = new ConfigStore(appDataRoot);
  const cluster = store.importCluster(source, "before rename");
  store.renameCluster(cluster.id, "after rename");
  fs.writeFileSync(store.paths.config, "{broken", "utf8");

  const recovered = store.load();
  assert.equal(recovered.clusters.length, 1);
  assert.equal(recovered.clusters[0].displayName, "before rename");
  assert.equal(fs.existsSync(path.join(appDataRoot, "config.broken.json")), true);

  const configPath = store.paths.config;
  const beforeAccessError = fs.readFileSync(configPath, "utf8");
  const originalRead = fs.readFileSync;
  fs.readFileSync = (target, ...args) => {
    if (target === configPath) {
      const error = new Error("denied");
      error.code = "EACCES";
      throw error;
    }
    return originalRead(target, ...args);
  };
  try {
    assert.throws(() => store.load(), { code: "EACCES" });
  } finally {
    fs.readFileSync = originalRead;
  }
  assert.equal(fs.readFileSync(configPath, "utf8"), beforeAccessError);
});

test("audit storage rotates at its configured size without losing the newest event", (t) => {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-audit-rotation-"));
  t.after(() => fs.rmSync(appDataRoot, { recursive: true, force: true }));
  const audit = new AuditStore(appDataRoot, () => {}, 512);

  for (let index = 0; index < 20; index += 1) {
    audit.append({ action: "bench", status: "ok", message: `event-${index}` });
  }

  const previousPath = path.join(appDataRoot, "logs", "audit.previous.jsonl");
  assert.equal(fs.existsSync(previousPath), true);
  assert.equal(audit.read(20)[0].message, "event-19");
  for (const file of [audit.filePath, previousPath]) {
    for (const line of fs.readFileSync(file, "utf8").trim().split("\n")) {
      assert.doesNotThrow(() => JSON.parse(line));
    }
  }
});

test("desktop.log starts again at its size and keeps the file before it", (t) => {
  // It used to grow for as long as KubeDeck was installed - past a hundred
  // megabytes in ten days of a few connected clusters.
  const logsDir = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-log-rotation-"));
  t.after(() => fs.rmSync(logsDir, { recursive: true, force: true }));
  const logPath = path.join(logsDir, "desktop.log");
  const previousPath = previousLogPath(logPath);
  assert.equal(previousPath, path.join(logsDir, "desktop.previous.log"));
  assert.equal(previousLogPath(path.join(logsDir, "audit.jsonl")), path.join(logsDir, "audit.previous.jsonl"));
  assert.equal(MAX_LOG_FILE_BYTES, 20 * 1024 * 1024);

  for (let index = 0; index < 100; index += 1) appendRotatingLog(logPath, `line-${String(index).padStart(4, "0")}\n`, 100);

  // Ten-byte lines against a hundred-byte cap: ten to a file, nothing split.
  assert.ok(fs.statSync(logPath).size <= 100);
  assert.ok(fs.statSync(previousPath).size <= 100);
  assert.deepEqual(fs.readdirSync(logsDir).sort(), ["desktop.log", "desktop.previous.log"], "one previous file, not a growing pile");
  assert.equal(fs.readFileSync(logPath, "utf8").trim().split("\n").at(-1), "line-0099", "the newest line is never the one dropped");
  assert.equal(fs.readFileSync(previousPath, "utf8").trim().split("\n").at(-1), "line-0089");

  // A file already past the cap - a log from before rotation existed - is
  // moved aside by the first line written after the update.
  fs.writeFileSync(logPath, "x".repeat(500));
  appendRotatingLog(logPath, "fresh\n", 100);
  assert.equal(fs.readFileSync(logPath, "utf8"), "fresh\n");
  assert.equal(fs.statSync(previousPath).size, 500);
});

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

function createFakeChild(onKill) {
  const child = new EventEmitter();
  child.pid = Math.floor(Math.random() * 100000) + 1000;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.killed = false;
  child.exitCode = null;
  child.kill = () => {
    if (child.killed) return true;
    child.killed = true;
    onKill?.();
    process.nextTick(() => {
      child.exitCode = null;
      child.emit("close", null, "SIGTERM");
    });
    return true;
  };
  return child;
}

// Every kubectl command the fake was asked to run, without the kubeconfig and
// timeout flags, so a test can say which commands a route issues.
const spawnedKubectlCommands = [];

function fakeKubectlSpawn(executable, args) {
  const child = createFakeChild();

  process.nextTick(() => {
    if (String(executable).includes("missing")) {
      const error = new Error(`spawn ${executable} ENOENT`);
      error.code = "ENOENT";
      child.emit("error", error);
      return;
    }

    const kubeconfigIndex = args.indexOf("--kubeconfig");
    const kubeconfigPath = kubeconfigIndex >= 0 ? args[kubeconfigIndex + 1] : "";
    const commandArgs = args.filter((arg, index) => {
      if (arg.startsWith("--request-timeout=")) return false;
      if (index === kubeconfigIndex || index === kubeconfigIndex + 1) return false;
      return true;
    });

    spawnedKubectlCommands.push(commandArgs.join(" "));

    let kubeconfig = "";
    if (kubeconfigPath && fs.existsSync(kubeconfigPath)) {
      kubeconfig = fs.readFileSync(kubeconfigPath, "utf8");
    }

    if (kubeconfig.includes("unavailable: true")) {
      child.stderr.write("Unable to connect to the server: connection refused");
      child.stderr.end();
      child.stdout.end();
      child.exitCode = 1;
      child.emit("close", 1, null);
      return;
    }

    if (commandArgs[0] === "version") {
      child.stdout.write(
        JSON.stringify({
          clientVersion: {
            gitVersion: "v1.31.0-test",
            platform: "windows/amd64",
          },
        }),
      );
    } else if (commandArgs[0] === "cluster-info") {
      child.stdout.write("Kubernetes control plane is running");
    } else if (commandArgs[0] === "get" && commandArgs[1] === "namespaces") {
      child.stdout.write(
        JSON.stringify({
          items: [{ metadata: { name: "default" } }, { metadata: { name: "kube-system" } }],
        }),
      );
    } else {
      child.stdout.write(JSON.stringify({ ok: true }));
    }

    child.stdout.end();
    child.stderr.end();
    child.exitCode = 0;
    child.emit("close", 0, null);
  });

  return child;
}

function hangingSpawnFactory(state) {
  return () => {
    const child = createFakeChild(() => {
      state.kills += 1;
    });
    state.children.push(child);
    return child;
  };
}

function oversizedSpawn() {
  const child = createFakeChild();
  process.nextTick(() => {
    child.stdout.write("x".repeat(100));
  });
  return child;
}

function websocketRequest(port, token, pathname = "/legacy/test/websocket") {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString("base64");
    const socket = net.connect({ host: "127.0.0.1", port });
    const chunks = [];
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    };

    socket.setTimeout(3000, () => {
      socket.destroy();
      reject(new Error("WebSocket test timed out"));
    });

    socket.on("connect", () => {
      socket.write(
        [
          `GET ${pathname}?token=${encodeURIComponent(token)} HTTP/1.1`,
          `Host: 127.0.0.1:${port}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Key: ${key}`,
          "Sec-WebSocket-Version: 13",
          "Origin: http://127.0.0.1:5173",
          "",
          "",
        ].join("\r\n"),
      );
    });

    socket.on("data", (chunk) => chunks.push(chunk));
    socket.on("end", finish);
    socket.on("close", finish);
    socket.on("error", reject);
  });
}

test("Node Gateway alpha.3 kubectl runtime contract", async (t) => {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-gateway-"));
  const goodSource = path.join(appDataRoot, "good.yaml");
  const unavailableSource = path.join(appDataRoot, "unavailable.yaml");
  fs.writeFileSync(goodSource, ["apiVersion: v1", "clusters:", "- cluster:", "    server: https://10.10.10.10:6443", "  name: test", "contexts: []", "current-context: test", ""].join("\n"), "utf8");
  fs.writeFileSync(unavailableSource, "apiVersion: v1\nunavailable: true\n", "utf8");
  t.after(() => fs.rmSync(appDataRoot, { recursive: true, force: true }));

  const legacy = http.createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");

    if (url.pathname === "/health") {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ ok: true }));
      return;
    }

    if (request.method === "POST" && url.pathname === "/resource-cache/clear") {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ cleared: 1 }));
      return;
    }

    if (url.pathname === "/json") {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ source: "python" }));
      return;
    }

    response.statusCode = 418;
    response.end("teapot");
  });

  legacy.on("upgrade", (request, socket) => {
    const key = request.headers["sec-websocket-key"];
    const accept = crypto.createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");

    socket.end(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`, "", "LEGACY_OK"].join("\r\n"));
  });

  const legacyUrl = await listen(legacy);
  const gateway = await startGateway({
    legacyBackendUrl: legacyUrl,
    sessionToken: TOKEN,
    legacyProcessId: () => 1234,
    appDataRoot,
    appVersion: "2.0.0-alpha.3",
    log: () => {},
    spawnKubectl: fakeKubectlSpawn,
  });

  t.after(async () => {
    await gateway.close();
    if (legacy.listening) await close(legacy);
  });

  const authHeaders = {
    "Content-Type": "application/json",
    "X-KubeDeck-Token": TOKEN,
  };

  const migrationResponse = await fetch(`${gateway.baseUrl}/migration/status`, {
    headers: authHeaders,
  });
  const migration = await migrationResponse.json();
  assert.equal(migration.mode, "node-only");
  assert.deepEqual(migration.clusterRuntime, { schemaVersion: 1, defaultExecutor: "node", podLogsFollow: "node", helper: { state: "unconfigured" } });
  assert.equal(migration.routes.totalExisting, 60);
  assert.equal(migration.routes.nodeOwned, 60);
  assert.equal(migration.routes.pythonOwned, 0);

  const kubectlStatus = await fetch(`${gateway.baseUrl}/kubectl/status`, {
    headers: authHeaders,
  });
  assert.equal(kubectlStatus.status, 200);
  const kubectlStatusBody = await kubectlStatus.json();
  assert.equal(kubectlStatusBody.ok, true);
  assert.equal(kubectlStatusBody.version.gitVersion, "v1.31.0-test");
  assert.match(kubectlStatusBody.commandPreview, /version --client -o json/);

  const noLastCluster = await fetch(`${gateway.baseUrl}/clusters/last/open`, {
    method: "POST",
    headers: authHeaders,
  });
  assert.deepEqual(await noLastCluster.json(), { cluster: null });

  const importGood = await fetch(`${gateway.baseUrl}/clusters/import`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      sourcePath: goodSource,
      displayName: "Good cluster",
    }),
  });
  const goodCluster = await importGood.json();
  assert.equal(importGood.status, 200);

  const commandsBeforeOpen = spawnedKubectlCommands.length;
  const openGood = await fetch(`${gateway.baseUrl}/clusters/${goodCluster.id}/open`, {
    method: "POST",
    headers: authHeaders,
  });
  assert.equal(openGood.status, 200);
  // Opening is one kubectl call: the namespace list is the reachability check.
  // A `cluster-info` before it cost a process and a credential exchange ahead
  // of the first table on every open.
  assert.deepEqual(spawnedKubectlCommands.slice(commandsBeforeOpen), ["get namespaces -o json"]);
  const opened = await openGood.json();
  assert.equal(opened.cluster.id, goodCluster.id);
  assert.equal(opened.cluster.lastOpened, true);
  assert.deepEqual(
    opened.namespaces.map((item) => item.metadata.name),
    ["default", "kube-system"],
  );

  const lastOpen = await fetch(`${gateway.baseUrl}/clusters/last/open`, {
    method: "POST",
    headers: authHeaders,
  });
  assert.equal(lastOpen.status, 200);
  assert.equal((await lastOpen.json()).cluster.id, goodCluster.id);

  const namespaces = await fetch(`${gateway.baseUrl}/clusters/${goodCluster.id}/namespaces`, { headers: authHeaders });
  assert.equal(namespaces.status, 200);
  assert.equal((await namespaces.json()).items.length, 2);

  const missingCluster = await fetch(`${gateway.baseUrl}/clusters/not-found/namespaces`, { headers: authHeaders });
  assert.equal(missingCluster.status, 404);
  assert.equal((await missingCluster.json()).detail.code, "CLUSTER_NOT_FOUND");

  const importMissingFile = await fetch(`${gateway.baseUrl}/clusters/import`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      sourcePath: goodSource,
      displayName: "Missing kubeconfig",
    }),
  });
  const missingFileCluster = await importMissingFile.json();
  fs.rmSync(missingFileCluster.kubeconfigPath);

  const missingFileOpen = await fetch(`${gateway.baseUrl}/clusters/${missingFileCluster.id}/open`, { method: "POST", headers: authHeaders });
  assert.equal(missingFileOpen.status, 400);
  assert.equal((await missingFileOpen.json()).detail.code, "CLUSTER_UNAVAILABLE");

  const importUnavailable = await fetch(`${gateway.baseUrl}/clusters/import`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      sourcePath: unavailableSource,
      displayName: "Unavailable cluster",
    }),
  });
  const unavailableCluster = await importUnavailable.json();

  const unavailableOpen = await fetch(`${gateway.baseUrl}/clusters/${unavailableCluster.id}/open`, { method: "POST", headers: authHeaders });
  assert.equal(unavailableOpen.status, 502);
  assert.equal((await unavailableOpen.json()).detail.code, "CLUSTER_UNAVAILABLE");

  const configPath = path.join(appDataRoot, "config.json");
  const desiredOrder = [unavailableCluster.id, goodCluster.id, missingFileCluster.id];
  const reorderResponse = await fetch(`${gateway.baseUrl}/clusters/order`, {
    method: "PUT",
    headers: authHeaders,
    body: JSON.stringify({ clusterIds: desiredOrder }),
  });
  assert.equal(reorderResponse.status, 200);
  const reordered = await reorderResponse.json();
  assert.deepEqual(
    reordered.clusters.map((cluster) => cluster.id),
    desiredOrder,
  );
  // The rail's tooltips read the server from whatever answered last.
  assert.equal(reordered.clusters.find((cluster) => cluster.id === goodCluster.id).server, "https://10.10.10.10:6443", "a reorder answers with the API servers too");
  assert.deepEqual(
    JSON.parse(fs.readFileSync(configPath, "utf8")).clusters.map((cluster) => cluster.id),
    desiredOrder,
  );

  const invalidReorder = await fetch(`${gateway.baseUrl}/clusters/order`, {
    method: "PUT",
    headers: authHeaders,
    body: JSON.stringify({
      clusterIds: [unavailableCluster.id, unavailableCluster.id, missingFileCluster.id],
    }),
  });
  assert.equal(invalidReorder.status, 422);
  assert.equal((await invalidReorder.json()).detail.code, "INVALID_CLUSTER_ORDER");

  const renameAfterReorder = await fetch(`${gateway.baseUrl}/clusters/${goodCluster.id}`, {
    method: "PATCH",
    headers: authHeaders,
    body: JSON.stringify({ displayName: "Renamed good cluster" }),
  });
  assert.equal(renameAfterReorder.status, 200);

  const reopenAfterReorder = await fetch(`${gateway.baseUrl}/clusters/${goodCluster.id}/open`, {
    method: "POST",
    headers: authHeaders,
  });
  assert.equal(reopenAfterReorder.status, 200);

  const listAfterRenameAndOpen = await fetch(`${gateway.baseUrl}/clusters`, {
    headers: authHeaders,
  });
  assert.deepEqual(
    (await listAfterRenameAndOpen.json()).clusters.map((cluster) => cluster.id),
    desiredOrder,
  );

  const removeAfterReorder = await fetch(`${gateway.baseUrl}/clusters/${unavailableCluster.id}`, { method: "DELETE", headers: authHeaders });
  assert.equal(removeAfterReorder.status, 200);

  const importAfterReorder = await fetch(`${gateway.baseUrl}/clusters/import`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ sourcePath: goodSource, displayName: "Newest cluster" }),
  });
  assert.equal(importAfterReorder.status, 200);
  const newestCluster = await importAfterReorder.json();
  const finalClusterList = await fetch(`${gateway.baseUrl}/clusters`, { headers: authHeaders });
  assert.deepEqual(
    (await finalClusterList.json()).clusters.map((cluster) => cluster.id),
    [goodCluster.id, missingFileCluster.id, newestCluster.id],
  );

  const auditText = fs.readFileSync(path.join(appDataRoot, "logs", "audit.jsonl"), "utf8");
  assert.match(auditText, /"action":"cluster.reorder"/);
  assert.doesNotMatch(auditText, new RegExp(unavailableCluster.kubeconfigPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  const badConfig = JSON.parse(fs.readFileSync(configPath, "utf8"));
  badConfig.settings.kubectlPath = path.join(appDataRoot, "missing", "kubectl.exe");
  fs.writeFileSync(configPath, JSON.stringify(badConfig, null, 2) + "\n", "utf8");

  const missingKubectl = await fetch(`${gateway.baseUrl}/kubectl/status`, {
    headers: authHeaders,
  });
  assert.equal(missingKubectl.status, 502);
  assert.equal((await missingKubectl.json()).detail.code, "KUBECTL_NOT_FOUND");

  const missingRoute = await fetch(`${gateway.baseUrl}/json`, {
    headers: authHeaders,
  });
  assert.equal(missingRoute.status, 404);
  assert.equal((await missingRoute.json()).detail.code, "ROUTE_NOT_FOUND");

  const gatewayPort = Number(new URL(gateway.baseUrl).port);
  const invalidWs = await websocketRequest(gatewayPort, "wrong-token");
  const closeFrameOffset = invalidWs.indexOf(Buffer.from([0x88]));
  assert.notEqual(closeFrameOffset, -1);
  assert.equal(invalidWs.readUInt16BE(closeFrameOffset + 2), 1008);
  assert.equal(invalidWs.toString("utf8", closeFrameOffset + 4), "Unauthorized");

  const validWs = await websocketRequest(gatewayPort, TOKEN);
  const unknownCloseOffset = validWs.indexOf(Buffer.from([0x88]));
  assert.notEqual(unknownCloseOffset, -1);
  assert.equal(validWs.readUInt16BE(unknownCloseOffset + 2), 1008);
});

test("Node kubectl runtime enforces timeout, output limit, and shutdown", async () => {
  const timeoutState = { kills: 0, children: [] };
  const timeoutRunner = new KubectlRunner(() => {}, hangingSpawnFactory(timeoutState));

  await assert.rejects(
    timeoutRunner.run(
      createKubectlCommand({
        args: ["get", "pods"],
        kubectlPath: "kubectl",
        timeoutSeconds: 0.02,
        maxOutputBytes: 1024,
      }),
    ),
    (error) => error.info?.code === "TIMEOUT",
  );
  assert.equal(timeoutState.kills, 1);
  await timeoutRunner.close();

  const outputRunner = new KubectlRunner(() => {}, oversizedSpawn);
  await assert.rejects(
    outputRunner.run(
      createKubectlCommand({
        args: ["get", "pods", "-o", "json"],
        kubectlPath: "kubectl",
        timeoutSeconds: 5,
        maxOutputBytes: 16,
      }),
    ),
    (error) => error.info?.code === "OUTPUT_TOO_LARGE",
  );
  await outputRunner.close();

  const shutdownState = { kills: 0, children: [] };
  const shutdownRunner = new KubectlRunner(() => {}, hangingSpawnFactory(shutdownState));
  const pending = shutdownRunner.run(
    createKubectlCommand({
      args: ["get", "pods"],
      kubectlPath: "kubectl",
      timeoutSeconds: 0,
      maxOutputBytes: 1024,
    }),
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(shutdownRunner.activeCount(), 1);
  await shutdownRunner.close();
  await assert.rejects(pending, (error) => error.info?.code === "KUBECTL_CANCELLED");
  assert.equal(shutdownState.kills, 1);
  assert.equal(shutdownRunner.activeCount(), 0);

  const abortState = { kills: 0, children: [] };
  const abortRunner = new KubectlRunner(() => {}, hangingSpawnFactory(abortState));
  const controller = new AbortController();
  const aborted = abortRunner.run(
    createKubectlCommand({
      args: ["get", "pods"],
      kubectlPath: "kubectl",
      timeoutSeconds: 0,
      maxOutputBytes: 1024,
    }),
    controller.signal,
  );
  controller.abort();
  await assert.rejects(aborted, (error) => error.info?.code === "KUBECTL_CANCELLED");
  assert.equal(abortState.kills, 1);
  assert.equal(abortRunner.activeCount(), 0);
  await abortRunner.close();
});

test("gateway checks origin before health, then credentials before cluster state", async (t) => {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-route-guards-"));
  t.after(() => fs.rmSync(appDataRoot, { recursive: true, force: true }));
  const source = path.join(appDataRoot, "source.yaml");
  fs.writeFileSync(source, "apiVersion: v1\n");
  const cluster = new ConfigStore(appDataRoot).importCluster(source, "guard-test");
  const spawn = t.mock.fn(fakeKubectlSpawn);
  const gateway = await startGateway({ sessionToken: TOKEN, appDataRoot, appVersion: "test", log: () => {}, spawnKubectl: spawn });
  t.after(() => gateway.close());
  const route = `/clusters/${cluster.id}/namespaces`;
  const auth = { "X-KubeDeck-Token": TOKEN };
  const blocked = { Origin: "https://blocked.invalid" };
  const health = await fetch(gateway.baseUrl + "/health");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, service: "kubedeck-backend", runtime: "node", gatewayVersion: "test" });
  const origin = "http://127.0.0.1:5173";
  const preflight = await fetch(gateway.baseUrl + route, { method: "OPTIONS", headers: { Origin: origin } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
  for (const [url, headers, status, code] of [
    ["/health", blocked, 403, "ORIGIN_NOT_ALLOWED"],
    [route, blocked, 403, "ORIGIN_NOT_ALLOWED"],
    [route, {}, 401, "UNAUTHORIZED"],
    [route, { "X-KubeDeck-Token": "invalid" }, 401, "UNAUTHORIZED"],
    [route, auth, 409, "CLUSTER_NOT_CONNECTED"],
    ["/clusters/missing/namespaces", auth, 404, "CLUSTER_NOT_FOUND"],
  ]) {
    const response = await fetch(gateway.baseUrl + url, { headers });
    assert.equal(response.status, status, code);
    assert.equal((await response.json()).detail.code, code);
  }
  assert.equal(spawn.mock.callCount(), 0);
});

test("a cluster stays disconnected until asked and reconnects after a quiet disconnect", async (t) => {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-cluster-connect-"));
  const source = path.join(appDataRoot, "source.yaml");
  fs.writeFileSync(source, "apiVersion: v1\n", "utf8");
  t.after(() => fs.rmSync(appDataRoot, { recursive: true, force: true }));

  const cluster = new ConfigStore(appDataRoot).importCluster(source, "connect-test");

  const gateway = await startGateway({
    sessionToken: TOKEN,
    appDataRoot,
    appVersion: "2.13.0",
    log: () => {},
    spawnKubectl: fakeKubectlSpawn,
  });
  t.after(async () => {
    await gateway.close();
  });

  const headers = { "Content-Type": "application/json", "X-KubeDeck-Token": TOKEN };
  const readConnected = async () => (await (await fetch(`${gateway.baseUrl}/config`, { headers })).json()).connectedClusterIds;

  // Importing a kubeconfig must not start anything: the load a user notices
  // comes from clusters KubeDeck talks to on its own.
  assert.deepEqual(await readConnected(), [], "an imported cluster is not connected");

  await fetch(`${gateway.baseUrl}/clusters/${cluster.id}/open`, { method: "POST", headers });
  assert.deepEqual(await readConnected(), [cluster.id], "opening a cluster connects it");

  // Nothing is open, so this needs no confirmation.
  const quiet = await fetch(`${gateway.baseUrl}/clusters/${cluster.id}/disconnect`, { method: "POST", headers });
  assert.equal(quiet.status, 200);
  assert.deepEqual((await quiet.json()).stopped, { watches: 0, portForwards: 0, terminals: 0, sshSessions: 0 });
  assert.deepEqual(await readConnected(), [], "disconnecting clears the state");

  // Disconnecting something already disconnected is not an error: the rail can
  // fire it twice and the second call is simply a no-op.
  assert.equal((await fetch(`${gateway.baseUrl}/clusters/${cluster.id}/disconnect`, { method: "POST", headers })).status, 200);

  const missing = await fetch(`${gateway.baseUrl}/clusters/does-not-exist/disconnect`, { method: "POST", headers });
  assert.equal(missing.status, 404);

  // The complaint this guard answers: a disconnected cluster still listed its
  // resources and still offered every action on them. One guard covers all of
  // /clusters/{id}/... so the next route added cannot forget to check.
  for (const [method, route] of [
    ["GET", "resources/pods?namespace=default"],
    ["GET", "pod-usage"],
    ["GET", "namespaces"],
    ["GET", "overview"],
    ["GET", "problems"],
    ["POST", "watches"],
  ]) {
    const refused = await fetch(`${gateway.baseUrl}/clusters/${cluster.id}/${route}`, { method, headers, body: method === "POST" ? "{}" : undefined });
    assert.equal(refused.status, 409, `${method} ${route} must be refused while disconnected`);
    assert.equal((await refused.json()).detail.code, "CLUSTER_NOT_CONNECTED");
  }

  // The kubeconfig stays reachable: a cluster you cannot reach is exactly the
  // one whose kubeconfig you need to edit.
  assert.equal((await fetch(`${gateway.baseUrl}/clusters/${cluster.id}/kubeconfig`, { headers })).status, 200);

  // And connecting brings it all back.
  await fetch(`${gateway.baseUrl}/clusters/${cluster.id}/open`, { method: "POST", headers });
  assert.notEqual((await fetch(`${gateway.baseUrl}/clusters/${cluster.id}/namespaces`, { headers })).status, 409);
});

test("saving settings does not make connected clusters look disconnected", async (t) => {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-settings-connection-"));
  const source = path.join(appDataRoot, "source.yaml");
  fs.writeFileSync(source, "apiVersion: v1\n", "utf8");
  t.after(() => fs.rmSync(appDataRoot, { recursive: true, force: true }));

  const cluster = new ConfigStore(appDataRoot).importCluster(source, "settings-test");
  const gateway = await startGateway({
    sessionToken: TOKEN,
    appDataRoot,
    appVersion: "2.13.0",
    log: () => {},
    spawnKubectl: fakeKubectlSpawn,
  });
  t.after(async () => {
    await gateway.close();
  });

  const headers = { "Content-Type": "application/json", "X-KubeDeck-Token": TOKEN };
  await fetch(`${gateway.baseUrl}/clusters/${cluster.id}/open`, { method: "POST", headers });

  const settings = (await (await fetch(`${gateway.baseUrl}/config`, { headers })).json()).settings;
  assert.deepEqual(settings.logHistory, { lines: 100000, sessionMiB: 32, totalMiB: 128 });
  const logHistory = { lines: 50000, sessionMiB: 16, totalMiB: 64 };
  const saved = await fetch(`${gateway.baseUrl}/settings`, { method: "PUT", headers, body: JSON.stringify({ settings: { ...settings, logsTailLines: 250, logHistory } }) });
  assert.deepEqual((await (await fetch(`${gateway.baseUrl}/config`, { headers })).json()).settings.logHistory, logHistory);
  assert.equal(saved.status, 200);

  // The renderer replaces its whole config with this response. Serialising it
  // without the connection state made every cluster in the rail look
  // disconnected while the backend carried on talking to them.
  assert.deepEqual((await saved.json()).connectedClusterIds, [cluster.id]);
  assert.deepEqual((await (await fetch(`${gateway.baseUrl}/config`, { headers })).json()).connectedClusterIds, [cluster.id], "and the cluster really is still connected");
});

test("config cache follows an atomic kubeconfig path change with preserved size and mtime", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-config-replace-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source.yaml");
  fs.writeFileSync(source, "apiVersion: v1\n");
  const store = new ConfigStore(root);
  const cluster = store.importCluster(source, "alpha");
  const file = store.paths.config;
  const timestamp = 1700000000;
  fs.utimesSync(file, timestamp, timestamp);
  const original = store.getCluster(cluster.id).kubeconfigPath;
  const updated = path.join(store.paths.kubeconfigs, `${crypto.randomUUID()}.yaml`);
  fs.writeFileSync(updated, "apiVersion: v1\ncurrent-context: beta\n");
  const replacement = `${file}.replacement`;
  fs.writeFileSync(replacement, fs.readFileSync(file, "utf8").replace(cluster.id + ".yaml", path.basename(updated)));
  fs.utimesSync(replacement, timestamp, timestamp);
  assert.equal(fs.statSync(replacement).size, fs.statSync(file).size);
  fs.renameSync(replacement, file);

  assert.notEqual(original, updated);
  assert.equal(store.getCluster(cluster.id).kubeconfigPath, updated);
  store.renameCluster(cluster.id, "renamed");
  assert.equal(new ConfigStore(root).getCluster(cluster.id).kubeconfigPath, updated);
});

// Both caches exist because every kubectl invocation used to read config.json
// and the kubeconfig from disk. Neither may hold a stale answer.
test("the config cache is checked against the file rather than trusted", (t) => {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-config-cache-"));
  t.after(() => fs.rmSync(appDataRoot, { recursive: true, force: true }));
  const source = path.join(appDataRoot, "source.yaml");
  fs.writeFileSync(source, "apiVersion: v1\n", "utf8");

  const store = new ConfigStore(appDataRoot);
  const cluster = store.importCluster(source, "before");
  assert.equal(store.load().clusters[0].displayName, "before");

  // A save through the store is visible immediately, whatever the file stamp
  // says: two writes can land inside the same millisecond.
  store.renameCluster(cluster.id, "after");
  assert.equal(store.load().clusters[0].displayName, "after");

  // An edit from outside - a second instance, or a hand-edited file - is
  // noticed as well.
  const external = JSON.parse(fs.readFileSync(store.paths.config, "utf8"));
  external.clusters[0].displayName = "edited by somebody else";
  fs.writeFileSync(store.paths.config, JSON.stringify(external, null, 2), "utf8");
  const future = new Date(Date.now() + 2000);
  fs.utimesSync(store.paths.config, future, future);
  assert.equal(store.load().clusters[0].displayName, "edited by somebody else");

  // What a caller gets back is its own: `updateSettings` and the cluster
  // mutations write into it before saving.
  const first = store.load();
  first.clusters[0].displayName = "scribbled on";
  assert.equal(store.load().clusters[0].displayName, "edited by somebody else");
});

test("the kubectl environment is rebuilt when the kubeconfig behind it changes", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-env-cache-"));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    clearKubectlEnvironmentCache();
  });
  const kubeconfig = path.join(root, "cluster.yaml");
  const withServer = (host) => `apiVersion: v1\nclusters:\n- cluster:\n    server: https://${host}:6443\n  name: c\n`;

  clearKubectlEnvironmentCache();
  fs.writeFileSync(kubeconfig, withServer("api.first.example.com"), "utf8");
  assert.match(kubectlEnvironment(kubeconfig).NO_PROXY, /api\.first\.example\.com/);

  // The same unchanged kubeconfig answers from the cache, and the environment
  // is shared rather than copied per command - callers spread it into their own
  // object when they need a different one.
  assert.equal(kubectlEnvironment(kubeconfig), kubectlEnvironment(kubeconfig));

  fs.writeFileSync(kubeconfig, withServer("api.second.example.com"), "utf8");
  const future = new Date(Date.now() + 2000);
  fs.utimesSync(kubeconfig, future, future);
  const rebuilt = kubectlEnvironment(kubeconfig);
  assert.match(rebuilt.NO_PROXY, /api\.second\.example\.com/);
  assert.doesNotMatch(rebuilt.NO_PROXY, /api\.first\.example\.com/);
  // The loopback and private ranges are still there.
  assert.match(rebuilt.NO_PROXY, /127\.0\.0\.1/);
  assert.equal(rebuilt.NO_PROXY, rebuilt.no_proxy);

  // A proxy setting changed in the process environment is picked up too.
  const previous = process.env.NO_PROXY;
  process.env.NO_PROXY = "corp.example.com";
  try {
    assert.match(kubectlEnvironment(kubeconfig).NO_PROXY, /corp\.example\.com/);
  } finally {
    if (previous === undefined) delete process.env.NO_PROXY;
    else process.env.NO_PROXY = previous;
  }
});

test("an imported kubeconfig is named after its cluster, not its file", (t) => {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-import-name-"));
  t.after(() => fs.rmSync(appDataRoot, { recursive: true, force: true }));
  const store = new ConfigStore(appDataRoot);
  const write = (name, content) => {
    const file = path.join(appDataRoot, name);
    fs.writeFileSync(file, content, "utf8");
    return file;
  };

  const single = write("config", "apiVersion: v1\nclusters:\n- cluster:\n    server: https://10.0.0.1:6443\n  name: k8s1-prod\ncontexts: []\n");
  assert.equal(store.importCluster(single).displayName, "k8s1-prod");

  const several = write(
    "admin.conf",
    [
      "apiVersion: v1",
      "clusters:",
      "- cluster: {server: https://a:6443}",
      "  name: first",
      "- cluster: {server: https://b:6443}",
      "  name: second",
      "contexts:",
      "- context: {cluster: second, user: admin}",
      "  name: admin@second",
      "current-context: admin@second",
    ].join("\n"),
  );
  assert.equal(store.importCluster(several).displayName, "second", "the cluster of the current context wins over the first one listed");

  assert.equal(store.importCluster(write("broken.yaml", "clusters: [\n")).displayName, "broken", "a file that does not parse goes by its file name");
  assert.equal(store.importCluster(write("empty.yaml", "apiVersion: v1\n")).displayName, "empty", "and so does one that names no cluster");
  assert.equal(store.importCluster(single, "  my name ").displayName, "my name", "a name given on import still wins");
  assert.equal(store.importCluster(single).displayName, "k8s1-prod (2)", "the same kubeconfig imported again is told apart");
  assert.equal(store.importCluster(single).displayName, "k8s1-prod (3)");
  assert.equal(store.importCluster(single, "k8s1-prod").displayName, "k8s1-prod", "a name somebody typed is kept as typed");

  const kubeadm = write("kubeadm.conf", "apiVersion: v1\nclusters:\n- cluster:\n    server: https://k8s1-mstr-001.test.local:6443\n  name: kubernetes\n");
  assert.equal(store.importCluster(kubeadm).displayName, "k8s1-mstr-001.test.local", "kubeadm names every cluster kubernetes; the API server's host tells them apart");

  const { configResponse } = require("../dist/main/backend/routes/config.js");
  const served = configResponse(store.load(), []).clusters;
  assert.equal(served.find((cluster) => cluster.displayName === "k8s1-prod").server, "https://10.0.0.1:6443", "the config names each cluster's API server");
  assert.equal(served.find((cluster) => cluster.displayName === "broken").server, "", "and says nothing for a kubeconfig that does not parse");
  assert.ok(!JSON.stringify(store.load()).includes('"server"'), "the server is read, never stored");
});

test("the kubeconfig picker opens where the last kubeconfig was picked", (t) => {
  const { readLastKubeconfigDirectory, rememberKubeconfigDirectory } = require("../dist/main/backend/config/lastDirectory.js");
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-last-dir-"));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-kubeconfigs-"));
  t.after(() => {
    fs.rmSync(appDataRoot, { recursive: true, force: true });
    fs.rmSync(folder, { recursive: true, force: true });
  });

  assert.equal(readLastKubeconfigDirectory(appDataRoot), undefined, "nothing picked yet, the system default");
  rememberKubeconfigDirectory(appDataRoot, path.join(folder, "prod.yaml"));
  assert.equal(readLastKubeconfigDirectory(appDataRoot), folder);
  fs.rmSync(folder, { recursive: true, force: true });
  assert.equal(readLastKubeconfigDirectory(appDataRoot), undefined, "a folder that is gone is not offered");
});
test("opens commit only reachable clusters and persist the last successful selection in click order", { timeout: 10000 }, async (t) => {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-open-order-"));
  t.after(() => fs.rmSync(appDataRoot, { recursive: true, force: true }));
  const store = new ConfigStore(appDataRoot);
  const add = (name, data = "apiVersion: v1\n") => {
    const file = path.join(appDataRoot, name + ".yaml");
    fs.writeFileSync(file, data);
    return store.importCluster(file, name);
  };
  const a = add("a"),
    b = add("b"),
    bad = add("bad", "unavailable: true\n");
  const waiting = Promise.withResolvers();
  const gateway = await startGateway({
    sessionToken: TOKEN,
    appDataRoot,
    appVersion: "fixture",
    log() {},
    spawnKubectl: (exe, args) => {
      if (args.includes(a.kubeconfigPath) && args.includes("namespaces")) {
        const child = createFakeChild();
        waiting.resolve(() => {
          child.stdout.end('{"items":[]}');
          child.stderr.end();
          child.emit("close", 0, null);
        });
        return child;
      }
      return fakeKubectlSpawn(exe, args);
    },
  });
  t.after(() => gateway.close());
  const headers = { "X-KubeDeck-Token": TOKEN };
  const open = (c) => fetch(gateway.baseUrl + "/clusters/" + c.id + "/open", { method: "POST", headers });
  const connected = async () => (await (await fetch(gateway.baseUrl + "/config", { headers })).json()).connectedClusterIds;
  assert.equal((await open(bad)).status, 502);
  assert.deepEqual(await connected(), []);
  const slow = open(a);
  const release = await waiting.promise;
  assert.deepEqual(await connected(), []);
  assert.equal((await open(b)).status, 200);
  assert.equal((await fetch(gateway.baseUrl + "/clusters/" + b.id + "/resource-definitions", { headers })).status, 200);
  release();
  assert.equal((await slow).status, 200);
  assert.deepEqual(new Set(await connected()), new Set([a.id, b.id]));
  assert.equal(store.lastOpenedCluster().id, b.id);
});

test("duplicate profile IDs block command selection and edits without replacing config", (t) => {
  const { clusterCommand } = require("../dist/main/backend/kubectl/clusterCommand.js");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-duplicate-profile-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ConfigStore(root);
  const source = path.join(root, "source.yaml");
  fs.writeFileSync(source, "apiVersion: v1\n");
  const first = store.importCluster(source, "production");
  store.importCluster(source, "staging");
  const config = store.load();
  config.clusters[1].id = first.id;
  const raw = JSON.stringify(config);
  fs.writeFileSync(store.paths.config, raw);
  assert.throws(() => clusterCommand(store, first.id, ["get", "pods"]), /duplicate cluster id/i);
  assert.throws(() => store.renameCluster(first.id, "renamed"), /duplicate cluster id/i);
  assert.throws(() => store.save(config), /duplicate cluster id/i);
  assert.equal(fs.readFileSync(store.paths.config, "utf8"), raw);
});

test("config recovery preserves the only profile backup when one entry is invalid", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-invalid-backup-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ConfigStore(root);
  const source = path.join(root, "source.yaml");
  fs.writeFileSync(source, "apiVersion: v1\n");
  store.importCluster(source, "production");
  const config = store.load();
  const backup = path.join(root, "config.backup.json");
  const raw = JSON.stringify({ ...config, clusters: [...config.clusters, {}] });
  fs.writeFileSync(backup, raw);
  fs.renameSync(store.paths.config, path.join(root, "offline.json"));

  assert.throws(() => new ConfigStore(root), /config.backup.json/);
  assert.equal(fs.existsSync(store.paths.config), false);
  fs.writeFileSync(store.paths.config, "{broken");
  assert.throws(() => store.load(), /config.backup.json/);
  assert.equal(fs.readFileSync(store.paths.config, "utf8"), "{broken");
  assert.equal(fs.readFileSync(backup, "utf8"), raw);
  fs.writeFileSync(backup, JSON.stringify(config));
  assert.equal(store.load().clusters[0].displayName, "production");
});

test("imported kubeconfigs keep credentials private even when the source is readable by others", { skip: process.platform === "win32" }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-private-import-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ConfigStore(root);
  const source = path.join(root, "source.yaml");
  const content = "apiVersion: v1\nusers:\n- name: demo\n  user:\n    token: fixture\n";
  fs.writeFileSync(source, content);
  fs.chmodSync(source, 0o644);
  const cluster = store.importCluster(source);
  assert.equal(fs.statSync(cluster.kubeconfigPath).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(cluster.kubeconfigPath, "utf8"), content);
  assert.equal(fs.statSync(source).mode & 0o777, 0o644);
});

test("profile safety: external links to managed files cannot overwrite adjacent backups", { skip: process.platform === "win32" }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-external-link-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ConfigStore(root);
  const external = path.join(root, "external");
  const source = path.join(root, "source.yaml");
  fs.writeFileSync(source, "kind: Config\n");
  const profile = store.importCluster(source);
  fs.symlinkSync(profile.kubeconfigPath, external);
  fs.writeFileSync(external + ".bak", "unrelated");
  const config = store.load();
  config.clusters[0].kubeconfigPath = external;
  store.save(config);
  const original = store.readKubeconfig(profile.id);
  assert.throws(() => store.writeKubeconfig(profile.id, "kind: Config\n# edit", original.revision), { code: "KUBECONFIG_NOT_EDITABLE" });
  assert.equal(fs.readFileSync(external + ".bak", "utf8"), "unrelated");
  assert.ok(fs.lstatSync(external).isSymbolicLink());
});

test("profile safety: existing managed credentials and backups are private after upgrade", { skip: process.platform === "win32" }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-private-upgrade-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "kubeconfigs");
  fs.mkdirSync(dir);
  fs.chmodSync(dir, 0o755);
  for (const name of ["old.yaml", "old.yaml.bak"]) {
    fs.writeFileSync(path.join(dir, name), "fixture");
    fs.chmodSync(path.join(dir, name), 0o644);
  }
  new ConfigStore(root);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
});

test("profile safety: recovery cannot discard the only damaged copy when archiving fails", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-archive-failure-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ConfigStore(root);
  const damaged = '{"clusters":[{"displayName":"production"}';
  fs.writeFileSync(store.paths.config, damaged);
  fs.mkdirSync(path.join(root, "config.broken.json"));
  assert.throws(() => store.load());
  assert.equal(fs.readFileSync(store.paths.config, "utf8"), damaged);
});

test("profile safety: backup rotation never overwrites another file sharing its inode", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-backup-inode-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ConfigStore(root);
  const snapshot = path.join(root, "saved-snapshot.json");
  fs.writeFileSync(snapshot, '{"saved":true}');
  fs.linkSync(snapshot, path.join(root, "config.backup.json"));
  store.save(store.load());
  assert.equal(fs.readFileSync(snapshot, "utf8"), '{"saved":true}');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "config.backup.json"), "utf8")), store.load());
});

test("profile guard refuses a different kubeconfig path under a connected ID", async (t) => {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-profile-guard-"));
  t.after(() => fs.rmSync(appDataRoot, { recursive: true, force: true }));
  const source = path.join(appDataRoot, "source.yaml");
  fs.writeFileSync(source, "apiVersion: v1\n");
  const store = new ConfigStore(appDataRoot);
  const cluster = store.importCluster(source);
  const gateway = await startGateway({ sessionToken: TOKEN, appDataRoot, appVersion: "test", log: () => {}, spawnKubectl: fakeKubectlSpawn });
  t.after(() => gateway.close());
  const call = (route, method = "GET") => fetch(gateway.baseUrl + "/clusters/" + cluster.id + route, { method, headers: { "X-KubeDeck-Token": TOKEN } });
  assert.equal((await call("/open", "POST")).status, 200);
  const config = store.load();
  config.clusters[0].kubeconfigPath = source;
  store.save(config);
  assert.equal((await call("/namespaces")).status, 409);
  assert.equal((await call("/disconnect", "POST")).status, 200);
  assert.equal((await call("/open", "POST")).status, 200);
});

test("profile guard cannot commit an open after the file changes during discovery", async (t) => {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-profile-guard-"));
  t.after(() => fs.rmSync(appDataRoot, { recursive: true, force: true }));
  const source = path.join(appDataRoot, "source.yaml");
  fs.writeFileSync(source, "apiVersion: v1\n");
  const store = new ConfigStore(appDataRoot);
  const cluster = store.importCluster(source);
  const gateway = await startGateway({
    sessionToken: TOKEN,
    appDataRoot,
    appVersion: "test",
    log: () => {},
    spawnKubectl: (executable, args) => {
      const child = fakeKubectlSpawn(executable, args);
      fs.writeFileSync(cluster.kubeconfigPath, "apiVersion: v1\ncurrent-context: other\n");
      return child;
    },
  });
  t.after(() => gateway.close());
  const call = (route, method = "GET") => fetch(gateway.baseUrl + "/clusters/" + cluster.id + route, { method, headers: { "X-KubeDeck-Token": TOKEN } });
  assert.equal((await call("/open", "POST")).status, 409);
  assert.equal((await call("/namespaces")).status, 409);
  assert.equal(store.lastOpenedCluster(), null);
});

test("profile guard stops a connected Node session after in-place context replacement", async (t) => {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-profile-guard-"));
  t.after(() => fs.rmSync(appDataRoot, { recursive: true, force: true }));
  const source = path.join(appDataRoot, "source.yaml");
  fs.writeFileSync(source, "apiVersion: v1\n");
  const store = new ConfigStore(appDataRoot);
  const cluster = store.importCluster(source);
  const gateway = await startGateway({ sessionToken: TOKEN, appDataRoot, appVersion: "test", log: () => {}, spawnKubectl: fakeKubectlSpawn });
  t.after(() => gateway.close());
  const call = (route, method = "GET") => fetch(gateway.baseUrl + "/clusters/" + cluster.id + route, { method, headers: { "X-KubeDeck-Token": TOKEN } });
  assert.equal((await call("/open", "POST")).status, 200);
  fs.writeFileSync(cluster.kubeconfigPath, "apiVersion: v1\ncurrent-context: production\n");
  const reply = await call("/namespaces");
  assert.equal(reply.status, 409);
  assert.equal((await reply.json()).detail.code, "KUBECONFIG_CHANGED");
});

test("profile guard checks a queued Node write again before dispatch", async () => {
  const runner = new KubectlRunner(
    () => {},
    () => assert.fail("unexpected spawn"),
    null,
    undefined,
    undefined,
    undefined,
    () => true,
  );
  const command = createKubectlCommand({ clusterId: "a", args: ["replace", "-f", "-"] });
  await assert.rejects(runner.run(command), (error) => error.info.code === "KUBECONFIG_CHANGED");
});

test("a pending YAML write cannot cross a Node disconnect and reconnect", async (t) => {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-write-generation-"));
  t.after(() => fs.rmSync(appDataRoot, { recursive: true, force: true }));
  const source = path.join(appDataRoot, "source.yaml");
  fs.writeFileSync(source, "apiVersion: v1\n");
  const cluster = new ConfigStore(appDataRoot).importCluster(source);
  const gate = Promise.withResolvers();
  let writes = 0;
  const gateway = await startGateway({
    appDataRoot,
    sessionToken: TOKEN,
    appVersion: "test",
    log: () => {},
    spawnKubectl(executable, args) {
      if (args.includes("jsonpath={.metadata.uid}")) {
        const child = createFakeChild();
        gate.resolve(child);
        return child;
      }
      if (args.includes("replace")) writes++;
      return fakeKubectlSpawn(executable, args);
    },
  });
  t.after(() => gateway.close());
  const call = (path, body) =>
    fetch(gateway.baseUrl + "/clusters/" + cluster.id + path, {
      method: body ? "PUT" : "POST",
      headers: { "X-KubeDeck-Token": TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  assert.equal((await call("/open")).status, 200);
  const result = call("/yaml/apply", {
    yaml: 'apiVersion: v1\nkind: ConfigMap\nmetadata: {name: demo, namespace: default, uid: original, resourceVersion: "1"}',
    confirmation: { clusterId: cluster.id, action: "apply", resource: "yaml", namespace: "default", name: "demo", uid: "original", kind: "ConfigMap", apiVersion: "v1", typedName: "demo" },
  });
  const child = await Promise.race([gate.promise, result.then(() => assert.fail("preflight missing"))]);
  assert.equal((await call("/disconnect")).status, 200);
  assert.equal((await call("/open")).status, 200);
  child.stdout.end("original");
  child.emit("close", 0);
  const response = await result;
  assert.equal(writes, 0);
  assert.equal(response.ok, false);
});

test("profile changes block direct JSON reads and kubectl fallback before dispatch", async () => {
  const command = createKubectlCommand({ clusterId: "a", args: ["get", "secret", "demo", "-o", "json"] });
  for (const changeDuringRead of [false, true]) {
    let changed = !changeDuringRead;
    let reads = 0;
    let spawns = 0;
    const direct = {
      async runJson() {
        reads++;
        changed = true;
        return null;
      },
    };
    const runner = new KubectlRunner(
      () => {},
      (...args) => {
        spawns++;
        return fakeKubectlSpawn(...args);
      },
      direct,
      undefined,
      undefined,
      undefined,
      () => changed,
    );
    await assert.rejects(runner.runJson(command), (error) => error.info.code === "KUBECONFIG_CHANGED");
    assert.equal(reads, Number(changeDuringRead));
    assert.equal(spawns, 0);
  }
});
