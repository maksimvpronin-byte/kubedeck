#!/usr/bin/env node
// Runs the built gateway against a real cluster and reports what it costs.
//
// Everything the contract suites measure is a fixture: a fake kubectl that
// answers instantly, or a benchmark over invented rows. This is the same code
// against a real API server, which is the only place the numbers behind a
// release actually live.
//
// READ-ONLY. It issues GETs, opens the cluster (which is a `cluster-info` and a
// namespace list), and starts one watch that it stops again. It never applies,
// deletes, scales, restarts or execs anything, and it never writes to the
// application's own app-data: the kubeconfig is copied into a temporary root
// that is removed at the end.
//
//   KUBEDECK_SMOKE_KUBECONFIG   path to a kubeconfig (required; without it this
//                               script explains itself and exits 0)
//   KUBEDECK_SMOKE_KUBECTL      kubectl binary (default: kubectl)
//   KUBEDECK_SMOKE_NAMESPACE    namespace for the scoped calls (default: all)
//   KUBEDECK_SMOKE_REPORT       write the timing table to this file as Markdown
//   KUBEDECK_SMOKE_DIRECT_API   0 to read through kubectl only; otherwise reads
//                               go through KubeDeck's own API client, as in the
//                               application
//   KUBEDECK_CLUSTER_BACKEND    auto and go use Go, node selects rollback mode
//   KUBEDECK_SMOKE_CLUSTER_HELPER  absolute path to the Go binary for a separate startup probe
//   KUBEDECK_SMOKE_LOG_POD     namespace/name of a known logging pod (default: first listed pod)
//   KUBEDECK_SMOKE_LOG_LINE    expected substring (default: any non-empty line)
//   KUBEDECK_SMOKE_BASELINE     an earlier report to compare against; every step
//                               gets a delta, and a step that got materially
//                               slower is called out (it does not fail the run -
//                               a real cluster is not a benchmark rig)
//
// Exit code is 1 if any check failed, 0 otherwise - including when it skipped.

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const distGateway = path.join(root, "apps/desktop/dist/main/backend/gateway.js");

function skip(reason, detail) {
  process.stdout.write(`cluster smoke: skipped - ${reason}\n`);
  if (detail) process.stdout.write(`${detail}\n`);
  process.exit(clusterBackend === "go" || process.env.KUBEDECK_SMOKE_KUBECONFIG ? 1 : 0);
}

const clusterBackend = process.env.KUBEDECK_CLUSTER_BACKEND ?? "auto";
if (!["auto", "node", "go"].includes(clusterBackend)) {
  process.stderr.write("Invalid KUBEDECK_CLUSTER_BACKEND; expected auto, node, or go\n");
  process.exit(1);
}
const useGo = clusterBackend !== "node";
if (clusterBackend === "go" && (!process.env.KUBEDECK_SMOKE_CLUSTER_HELPER || !process.env.KUBEDECK_SMOKE_KUBECONFIG)) {
  process.stderr.write("Strict Go smoke requires KUBEDECK_SMOKE_CLUSTER_HELPER and KUBEDECK_SMOKE_KUBECONFIG\n");
  process.exit(1);
}

const kubeconfig = process.env.KUBEDECK_SMOKE_KUBECONFIG ?? "";
if (!kubeconfig) {
  skip(
    "no cluster to talk to",
    [
      "",
      "Set KUBEDECK_SMOKE_KUBECONFIG to a kubeconfig and run it again:",
      "",
      "  KUBEDECK_SMOKE_KUBECONFIG=~/.kube/config npm run smoke:cluster",
      "",
      "Optional: KUBEDECK_SMOKE_KUBECTL (kubectl binary), KUBEDECK_SMOKE_NAMESPACE,",
      "KUBEDECK_SMOKE_REPORT (write the timing table to a file).",
    ].join("\n"),
  );
}
if (!fs.existsSync(kubeconfig)) skip(`kubeconfig not found: ${kubeconfig}`);
if (!fs.existsSync(distGateway)) skip("the gateway is not built", "Run `npm run build` first.");

const { WebSocket } = require(path.join(root, "node_modules/ws"));
const { startGateway } = require(distGateway);
const { runtimeOptions } = require(path.join(root, "apps/desktop/dist/main/backend/clusterClient/runtime.js"));
const { ConfigStore } = require(path.join(root, "apps/desktop/dist/main/backend/config/configStore.js"));

const namespace = process.env.KUBEDECK_SMOKE_NAMESPACE || "all";
const kubectlPath = process.env.KUBEDECK_SMOKE_KUBECTL || "kubectl";
const directApi = process.env.KUBEDECK_SMOKE_DIRECT_API !== "0";
const clusterHelperPath =
  process.env.KUBEDECK_SMOKE_CLUSTER_HELPER ?? (useGo ? path.join(root, "apps/desktop/build/cluster-go", process.platform === "win32" ? "kubedeck-cluster.exe" : "kubedeck-cluster") : undefined);
const token = crypto.randomBytes(24).toString("hex");
const headers = { "Content-Type": "application/json", "X-KubeDeck-Token": token };

// A previous report, read back from its own Markdown table.
function readBaseline(file) {
  if (!file) return new Map();
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    process.stdout.write(`cluster smoke: no baseline at ${file}, reporting absolute timings only\n`);
    return new Map();
  }
  const rows = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\|\s*(.+?)\s*\|\s*(\d+)\s*\|/);
    if (!match || match[1] === "step") continue;
    rows.set(match[1], Number(match[2]));
  }
  return rows;
}

const baseline = readBaseline(process.env.KUBEDECK_SMOKE_BASELINE);
// A step is only worth mentioning when it moved by both a factor and an amount:
// a 3 ms call that became 6 ms is noise on a real cluster.
const SLOWER_FACTOR = 1.5;
const SLOWER_MS = 100;

const steps = [];
const failures = [];
const regressions = [];
const logLines = [];

function record(name, ms, detail) {
  const previous = baseline.get(name);
  const delta = previous === undefined ? "" : `${ms - previous >= 0 ? "+" : ""}${Math.round(ms - previous)} ms vs baseline`;
  steps.push({ name, ms, detail: detail ?? "", previous, delta });
  if (previous !== undefined && ms > previous * SLOWER_FACTOR && ms - previous > SLOWER_MS) {
    regressions.push({ name, ms, previous });
  }
  const suffix = [detail, delta].filter(Boolean).join(", ");
  process.stdout.write(`  ${String(Math.round(ms)).padStart(6)} ms  ${name}${suffix ? `  (${suffix})` : ""}\n`);
}

function check(name, run) {
  try {
    run();
    process.stdout.write(`     ok      ${name}\n`);
  } catch (error) {
    failures.push({ name, message: error instanceof Error ? error.message : String(error) });
    process.stdout.write(`     FAIL    ${name}: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

async function timed(name, run, detail) {
  const started = process.hrtime.bigint();
  const value = await run();
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  record(name, ms, typeof detail === "function" ? detail(value) : detail);
  return { value, ms };
}

async function main() {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-smoke-"));
  let gateway = null;
  let runtime;

  try {
    const store = new ConfigStore(appDataRoot);
    const cluster = store.importCluster(kubeconfig, "smoke");
    const config = store.load();
    config.settings.kubectlPath = kubectlPath;
    config.settings.directApi = directApi;
    store.save(config, false);

    process.stdout.write(`cluster smoke: read-only, ${directApi ? "direct API client" : "kubectl only"}, temporary app data in ${appDataRoot}\n\n`);

    gateway = await startGateway({
      sessionToken: token,
      appDataRoot,
      clusterHelperPath,
      ...runtimeOptions(useGo ? "go" : "node"),
      appVersion: require(path.join(root, "package.json")).version,
      log: (message) => logLines.push(message),
      directApi: !useGo,
      ...(useGo
        ? {
            spawnKubectl() {
              throw new Error("Unexpected Node cluster CLI execution");
            },
          }
        : {}),
    });

    const get = async (route, init) => {
      const response = await fetch(`${gateway.baseUrl}${route}`, { headers, ...init });
      const body = await response.json();
      if (!response.ok) throw new Error(`${route} -> ${response.status} ${JSON.stringify(body).slice(0, 200)}`);
      return body;
    };
    const items = (body) => (Array.isArray(body?.items) ? body.items : []);
    const count = (body) => `${items(body).length} items`;

    if (clusterHelperPath) {
      await timed("Go helper startup and health probe", () => gateway.checkClusterHelper());
    }

    // --- opening the cluster ---------------------------------------------
    const opened = await timed(
      "open cluster",
      () => get(`/clusters/${cluster.id}/open`, { method: "POST" }),
      (body) => `${body?.namespaces?.length ?? 0} namespaces`,
    );
    check("the cluster reports namespaces", () => assert.ok(Array.isArray(opened.value.namespaces)));

    // --- the lists a table loads ------------------------------------------
    const pods = await timed("GET resources/pods (namespace=" + namespace + ")", () => get(`/clusters/${cluster.id}/resources/pods?namespace=${namespace}&forceRefresh=true`), count);
    check("pod rows carry the fields the table reads", () => {
      const row = items(pods.value)[0];
      if (!row) return;
      for (const field of ["uid", "name", "namespace", "phase", "ready", "restarts", "labelsText"]) {
        assert.ok(field in row, `pod row is missing ${field}`);
      }
    });
    check("pod usage is either a reading or empty, never the literal N/A", () => {
      for (const row of items(pods.value)) assert.notEqual(row.cpuUsage, "N/A");
    });

    const nodes = await timed("GET resources/nodes", () => get(`/clusters/${cluster.id}/resources/nodes?namespace=_cluster&forceRefresh=true`), count);
    check("node rows carry allocatable and usage columns", () => {
      const row = items(nodes.value)[0];
      if (!row) return;
      for (const field of ["name", "status", "cpuAllocatableRaw", "memoryAllocatableRaw"]) {
        assert.ok(field in row, `node row is missing ${field}`);
      }
    });

    await timed("GET resources/deployments", () => get(`/clusters/${cluster.id}/resources/deployments?namespace=${namespace}&forceRefresh=true`), count);
    await timed("GET resources/events", () => get(`/clusters/${cluster.id}/resources/events?namespace=${namespace}&forceRefresh=true`), count);
    await timed("GET namespaces", () => get(`/clusters/${cluster.id}/namespaces`), count);
    await timed("GET pod-usage", () => get(`/clusters/${cluster.id}/pod-usage?namespace=${namespace}`), count);

    // --- the panels that walk the whole cluster (2.22.1) -------------------
    // Problems goes first, and after the shared window from any earlier call
    // has expired: it is the only way to see what one of these panels costs
    // when it has to read the cluster itself.
    await new Promise((resolve) => setTimeout(resolve, 5500));
    const problemsCold = await timed("GET problems (cold)", () => get(`/clusters/${cluster.id}/problems`), count);
    check("problems are shaped for the table", () => {
      const row = items(problemsCold.value)[0];
      if (!row) return;
      for (const field of ["uid", "severity", "kind", "resource", "reason"]) assert.ok(field in row, `problem row is missing ${field}`);
    });

    const overview = await timed(
      "GET overview (four of its nine lists are shared with Problems)",
      () => get(`/clusters/${cluster.id}/overview?namespace=${namespace}`),
      (body) => `verdict ${body?.verdict?.tone ?? "?"}`,
    );
    check("overview reports nodes and workloads", () => {
      assert.ok(typeof overview.value?.summary?.nodesTotal === "number");
      assert.ok(Array.isArray(overview.value?.workloads));
    });

    // Observed, not asserted: within the five-second window the source lists
    // are reused, so this call should be markedly cheaper than the cold one.
    // Timing against a real API server is too noisy to fail a build on.
    const problemsWarm = await timed("GET problems (inside the shared window)", () => get(`/clusters/${cluster.id}/problems`), count);
    record("shared-source reuse", problemsCold.ms - problemsWarm.ms, `${Math.round(problemsCold.ms)} ms cold vs ${Math.round(problemsWarm.ms)} ms warm`);

    // --- search (2.22.4) ---------------------------------------------------
    const firstPod = items(pods.value)[0];
    const query = firstPod ? String(firstPod.name).slice(0, 12) : "kube";
    const search = await timed(`GET search q=${query}`, () => get(`/clusters/${cluster.id}/search?q=${encodeURIComponent(query)}&namespace=${namespace}&limit=40`), count);
    check("search finds the pod it was given the name of", () => {
      if (!firstPod) return;
      assert.ok(
        items(search.value).some((row) => row.name === firstPod.name),
        `search for ${query} did not return ${firstPod.name}`,
      );
    });
    await timed("GET search q=no-such-resource-anywhere", () => get(`/clusters/${cluster.id}/search?q=no-such-resource-anywhere&namespace=${namespace}&limit=40`), count);

    // --- the drawer fan-out ------------------------------------------------
    if (firstPod) {
      await timed(
        "GET related resources of a pod",
        () => get(`/clusters/${cluster.id}/resources/pods/${encodeURIComponent(String(firstPod.namespace))}/${encodeURIComponent(String(firstPod.name))}/related`),
        count,
      );
      await timed(
        "GET pod YAML",
        async () => {
          const response = await fetch(`${gateway.baseUrl}/clusters/${cluster.id}/resources/pods/${encodeURIComponent(String(firstPod.namespace))}/${encodeURIComponent(String(firstPod.name))}/yaml`, {
            headers,
          });
          const text = await response.text();
          if (!response.ok) throw new Error(`yaml -> ${response.status}`);
          return text;
        },
        (text) => `${Math.round(String(text).length / 1024)} KiB`,
      );
    }

    // --- an abandoned request stops its work (2.22.0) ----------------------
    const before = logLines.length;
    const controller = new AbortController();
    const abandoned = fetch(`${gateway.baseUrl}/clusters/${cluster.id}/resources/pods?namespace=${namespace}&forceRefresh=true`, { headers, signal: controller.signal });
    setTimeout(() => controller.abort(), 40);
    await abandoned.then(
      () => undefined,
      () => undefined,
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    check("an abandoned request is not logged as a failure", () => {
      const failed = logLines.slice(before).filter((line) => line.includes("failed"));
      assert.deepEqual(failed, []);
    });
    const afterAbort = await timed("GET resources/pods after an abandoned one", () => get(`/clusters/${cluster.id}/resources/pods?namespace=${namespace}&forceRefresh=true`), count);
    check("the gateway still answers normally after an abort", () => assert.ok(Array.isArray(items(afterAbort.value))));

    // --- watch -------------------------------------------------------------
    const watch = await timed(
      "POST watch on pods",
      () =>
        get(`/clusters/${cluster.id}/watches`, {
          method: "POST",
          body: JSON.stringify({ resource: "pods", namespace }),
        }),
      (body) => `status ${body?.status ?? "?"}`,
    );
    check("the watch is running", () => assert.equal(watch.value.status, "running"));
    const status = await get("/watches/status");
    check("the watch appears in status", () => assert.ok((status.watches ?? []).some((session) => session.id === watch.value.id)));
    await timed("DELETE watch", async () => {
      const response = await fetch(`${gateway.baseUrl}/watches/${watch.value.id}`, { method: "DELETE", headers });
      if (!response.ok) throw new Error(`stop watch -> ${response.status}`);
      return response.json();
    });
    const afterStop = await get("/watches/status");
    check("a stopped watch leaves the status list", () => assert.ok(!(afterStop.watches ?? []).some((session) => session.id === watch.value.id)));

    // --- following a pod's logs (2.23.0) -----------------------------------
    const logPod = process.env.KUBEDECK_SMOKE_LOG_POD;
    const expectedLine = process.env.KUBEDECK_SMOKE_LOG_LINE;
    const target = logPod ? items(pods.value).find((pod) => `${pod.namespace}/${pod.name}` === logPod) : firstPod;
    assert.ok(target, logPod ? `Log pod ${logPod} was not listed` : "No pod available for the log stream check");

    const streamUrl = new URL(gateway.baseUrl);
    streamUrl.protocol = "ws:";
    streamUrl.pathname = `/clusters/${cluster.id}/pods/${encodeURIComponent(String(target.namespace))}/${encodeURIComponent(String(target.name))}/logs/stream`;
    streamUrl.searchParams.set("tail", "20");
    streamUrl.searchParams.set("token", token);

    let stream;
    try {
      await timed(
        "WS pod logs stream, first matching line",
        () =>
          new Promise((resolve, reject) => {
            let connected = false;
            stream = new WebSocket(streamUrl.toString(), { origin: "http://127.0.0.1:5173" });
            const timer = setTimeout(() => reject(new Error("No matching log line within 10s")), 10_000);
            stream.on("close", (code) => {
              clearTimeout(timer);
              reject(new Error(`Log stream closed before a matching line (code ${code})`));
            });
            stream.on("error", (error) => {
              clearTimeout(timer);
              reject(error);
            });
            stream.on("message", (raw) => {
              try {
                const message = JSON.parse(String(raw));
                if (message.type === "status") {
                  assert.equal(message.pod, String(target.name));
                  connected = true;
                }
                if (message.type === "error") throw new Error(message.message || "Log stream failed");
                if (connected && message.type === "lines" && message.lines.some((line) => (expectedLine ? line.includes(expectedLine) : line.length > 0))) {
                  clearTimeout(timer);
                  resolve();
                }
              } catch (error) {
                clearTimeout(timer);
                reject(error);
              }
            });
          }),
      );
      if (stream.readyState !== WebSocket.CLOSED) {
        const closed = once(stream, "close", { signal: AbortSignal.timeout(3000) });
        stream.close();
        await closed;
      }
    } finally {
      stream?.terminate();
    }

    const migration = await get("/migration/status");
    runtime = migration.clusterRuntime;
    check("migration status describes the Gateway and cluster executor", () => {
      assert.equal(migration.gateway.runtime, "node");
      assert.equal(migration.routes.pythonOwned, 0);
      assert.equal(runtime.schemaVersion, 1);
      assert.equal(runtime.defaultExecutor, useGo ? "go" : "node");
      assert.equal(runtime.access ?? runtime.defaultExecutor, useGo ? "go" : "node");
      assert.equal(runtime.podExec ?? runtime.defaultExecutor, useGo ? "go" : "node");
      assert.equal(runtime.podLogsOnce ?? runtime.defaultExecutor, useGo ? "go" : "node");
      assert.equal(runtime.deploymentLogs ?? runtime.defaultExecutor, useGo ? "go" : "node");
      assert.equal(runtime.podLogsFollow, useGo ? "go" : "node");
      assert.equal(runtime.namespaces ?? runtime.defaultExecutor, useGo ? "go" : "node");
      assert.equal(runtime.discovery ?? runtime.defaultExecutor, useGo ? "go" : "node");
      assert.equal(runtime.resourceLists ?? runtime.defaultExecutor, useGo ? "go" : "node");
      assert.equal(runtime.watches ?? runtime.defaultExecutor, useGo ? "go" : "node");
      assert.equal(runtime.resourceEvents ?? runtime.defaultExecutor, useGo ? "go" : "node");
      assert.equal(runtime.serviceEndpoints ?? runtime.defaultExecutor, useGo ? "go" : "node");
      assert.equal(runtime.yamlDescribe ?? runtime.defaultExecutor, useGo ? "go" : "node");
      assert.equal(runtime.metrics ?? runtime.defaultExecutor, useGo ? "go" : "node");
      assert.equal(runtime.helper.state, clusterHelperPath ? "ready" : "unconfigured");
    });
  } finally {
    if (gateway) await gateway.close();
    fs.rmSync(appDataRoot, { recursive: true, force: true });
  }

  const report = [
    `# KubeDeck cluster smoke - ${new Date().toISOString()}`,
    "",
    `kubectl: \`${kubectlPath}\`, namespace scope: \`${namespace}\``,
    `Default cluster executor: ${runtime?.defaultExecutor ?? "unknown"}`,
    `Namespaces executor: ${runtime?.namespaces ?? runtime?.defaultExecutor ?? "unknown"}`,
    `Pod log follow executor: ${runtime?.podLogsFollow ?? "unknown"}`,
    `Go helper: ${runtime?.helper?.state ?? "unknown"}${runtime?.helper?.state === "ready" ? ` (${runtime.helper.version}, protocol ${runtime.helper.protocolVersion})` : ""}`,
    "",
    "| step | ms | detail |",
    "|---|---:|---|",
    ...steps.map((step) => `| ${step.name} | ${Math.round(step.ms)} | ${[step.detail, step.delta].filter(Boolean).join(", ")} |`),
    "",
    failures.length ? `**${failures.length} check(s) failed:**` : "All checks passed.",
    ...failures.map((failure) => `- ${failure.name}: ${failure.message}`),
    regressions.length ? `\n**${regressions.length} step(s) materially slower than the baseline:**` : "",
    ...regressions.map((step) => `- ${step.name}: ${Math.round(step.previous)} ms -> ${Math.round(step.ms)} ms`),
    "",
  ].join("\n");

  if (process.env.KUBEDECK_SMOKE_REPORT) {
    fs.writeFileSync(process.env.KUBEDECK_SMOKE_REPORT, report, "utf8");
    process.stdout.write(`\nreport written to ${process.env.KUBEDECK_SMOKE_REPORT}\n`);
  }

  if (regressions.length) {
    process.stdout.write(`\ncluster smoke: ${regressions.length} step(s) materially slower than the baseline\n`);
    for (const step of regressions) process.stdout.write(`  ${step.name}: ${Math.round(step.previous)} ms -> ${Math.round(step.ms)} ms\n`);
  }
  process.stdout.write(failures.length ? `\ncluster smoke: ${failures.length} check(s) FAILED\n` : "\ncluster smoke: all checks passed\n");
  process.exit(failures.length ? 1 : 0);
}

main().catch((error) => {
  process.stderr.write(`cluster smoke: ${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
