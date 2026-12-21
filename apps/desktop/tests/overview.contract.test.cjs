const test = require("node:test");
const assert = require("node:assert/strict");
const { buildOverviewSnapshot } = require("../dist/main/backend/overview/overviewEngine.js");
const { buildOverviewResponse } = require("../dist/main/backend/routes/overview.js");
const { KubectlError } = require("../dist/main/backend/kubectl/errors.js");
const { buildProblemsResponse } = require("../dist/main/backend/routes/problems.js");
const { clearAggregateSourceCache } = require("../dist/main/backend/cache/aggregateSourceCache.js");

test("overview snapshot keeps health conservative and summaries actionable", () => {
  const snapshot = buildOverviewSnapshot(
    "cluster-1",
    ["all"],
    {
      nodes: [
        {
          uid: "node-1",
          name: "worker-a",
          status: "Ready",
          labels: { "node-role.kubernetes.io/worker": "", "topology.kubernetes.io/zone": "a" },
          cpuUsageRaw: "500m",
          cpuAllocatableRaw: "2",
          memoryUsageRaw: "1Gi",
          memoryAllocatableRaw: "4Gi",
          diskUsageRaw: 10 * 1024 ** 3,
          diskObservedCapacityRaw: 100 * 1024 ** 3,
          kubeletVersion: "v1.31.0",
          architecture: "arm64",
        },
        {
          uid: "node-2",
          name: "worker-b",
          status: "Ready",
          labels: { "node-role.kubernetes.io/worker": "", "topology.kubernetes.io/zone": "b" },
          cpuUsageRaw: "1",
          cpuAllocatableRaw: "4",
          memoryUsageRaw: "2Gi",
          memoryAllocatableRaw: "8Gi",
          diskUsageRaw: 20 * 1024 ** 3,
          diskObservedCapacityRaw: 200 * 1024 ** 3,
          kubeletVersion: "v1.31.0",
          architecture: "arm64",
        },
        {
          uid: "node-3",
          name: "master",
          status: "Ready",
          labels: { "node-role.kubernetes.io/control-plane": "" },
          cpuUsageRaw: "8",
          cpuAllocatableRaw: "10",
          memoryUsageRaw: "8Gi",
          memoryAllocatableRaw: "10Gi",
        },
        {
          uid: "node-4",
          name: "ingress",
          status: "Ready",
          labels: { "node-role.kubernetes.io/ingress": "true" },
          cpuUsageRaw: "4",
          cpuAllocatableRaw: "8",
          memoryUsageRaw: "4Gi",
          memoryAllocatableRaw: "8Gi",
        },
      ],
      pods: [
        { uid: "pod-1", name: "api", namespace: "default", phase: "Running", ready: "1/1" },
        { uid: "pod-2", name: "worker", namespace: "tools", phase: "Pending", ready: "0/1" },
      ],
      deployments: [{ uid: "dep-1", name: "api", namespace: "default", ready: "1/1" }],
      events: [],
      persistentvolumeclaims: [],
    },
    [],
  );
  assert.equal(snapshot.verdict.tone, "pending");
  assert.equal(snapshot.summary.nodesReady, 4);
  assert.equal(snapshot.summary.podsReady, 1);
  assert.equal(snapshot.capacity.workerNodes, 2);
  assert.deepEqual(snapshot.capacity.excluded, { controlPlane: 1, etcd: 0, ingress: 1 });
  const roleGroups = snapshot.capacity.views.find((view) => view.key === "role").groups;
  const workers = roleGroups.find((group) => group.name === "workers");
  assert.equal(workers.cpu.used, 1500);
  assert.equal(workers.cpu.allocatable, 6000);
  assert.equal(workers.memory.available, 9 * 1024 ** 3);
  assert.equal(workers.storage.used, 30 * 1024 ** 3);
  assert.equal(workers.storage.available, 270 * 1024 ** 3);
  assert.deepEqual(
    roleGroups.map((group) => group.name),
    ["workers", "control-plane", "ingress"],
  );
  assert.deepEqual(
    snapshot.capacity.views.find((view) => view.key === "label:topology.kubernetes.io/zone").groups.map((group) => group.name),
    ["a", "b", "control-plane", "ingress"],
  );
  assert.deepEqual(snapshot.clusterProfile.kubernetesVersions, ["v1.31.0"]);
  assert.equal(snapshot.workloads.find((item) => item.resource === "pods").pending, 1);
});

test("historical warnings and restart counts do not hide a healthy cluster", () => {
  const sources = {
    nodes: [{ uid: "node", name: "node", status: "Ready, SchedulingDisabled", unschedulable: true }],
    pods: [{ uid: "healthy", name: "api", namespace: "default", phase: "Running", ready: "1/1", restarts: 12 }],
    events: [{ uid: "old", type: "Warning", reason: "FailedScheduling", message: "Insufficient cpu" }],
  };
  const snapshot = buildOverviewSnapshot("cluster", ["all"], sources, []);
  assert.equal(snapshot.verdict.tone, "success");
  assert.equal(snapshot.summary.critical, 0);
  assert.equal(snapshot.summary.warning, 0);
  assert.equal(snapshot.sources.events, 1);
  assert.equal(snapshot.clusterProfile.schedulingDisabled, 1);

  const withPending = { ...sources, pods: [...sources.pods, { uid: "pending", phase: "Pending", ready: "0/1" }] };
  assert.equal(buildOverviewSnapshot("cluster", ["all"], withPending, []).verdict.tone, "pending");
  const withFailure = { ...sources, pods: [{ ...sources.pods[0], ready: "0/1", containerProblems: "CrashLoopBackOff" }] };
  assert.equal(buildOverviewSnapshot("cluster", ["all"], withFailure, []).verdict.tone, "danger");
});

test("overview sources load concurrently and preserve partial failures", async () => {
  let active = 0;
  let maximum = 0;
  const runner = {
    async run() {
      return { stdout: "", stderr: "", exitCode: 0 };
    },
    async runJson(command) {
      active += 1;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      const resource = command.args[1];
      if (resource === "resourcequotas") {
        throw new KubectlError({ code: "KUBECTL_FAILED", message: "metrics unavailable", rawStderr: "", commandPreview: "kubectl get resourcequotas" });
      }
      return { items: [] };
    },
  };
  const configStore = {
    load: () => ({ settings: { restartProblemThreshold: 3 }, clusters: [{ id: "cluster-1" }] }),
    getCluster: () => ({ id: "cluster-1" }),
  };
  const response = await buildOverviewResponse(configStore, runner, "cluster-1", ["all"]);
  assert.ok(maximum > 1);
  assert.equal(response.verdict.tone, "neutral");
  assert.equal(response.errors.length, 1);
});

test("overview bounds how many lists it starts at once, filters events, and shares them with Problems", async () => {
  clearAggregateSourceCache();
  const commands = [];
  let active = 0;
  let maximum = 0;
  const runner = {
    async run() {
      return { stdout: "", stderr: "", exitCode: 0 };
    },
    async runJson(command) {
      // Node usage is a Metrics API read now; it is not one of the lists.
      if (command.args.some((arg) => arg.startsWith("/apis/metrics.k8s.io/"))) return { items: [] };
      commands.push(command.args);
      active += 1;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return { items: [] };
    },
  };
  const configStore = {
    load: () => ({ settings: { kubectlPath: "kubectl", restartProblemThreshold: 3 }, clusters: [{ id: "cluster-1" }] }),
    getCluster: () => ({ id: "cluster-1" }),
  };

  await buildOverviewResponse(configStore, runner, "cluster-1", ["all"]);
  assert.equal(commands.length, 10);
  // Nine at once was a burst of kubectl processes every ten seconds, on top of
  // the per-node kubelet requests the node source starts.
  assert.ok(maximum <= 3, `expected at most 3 concurrent lists, saw ${maximum}`);
  assert.ok(maximum > 1, "and still more than one at a time");
  assert.deepEqual(
    commands.find((args) => args[1] === "events"),
    ["get", "events", "-A", "--field-selector", "type=Warning", "-o", "json"],
  );

  // Switching to the Problems panel asks for five kinds Overview just read.
  await buildProblemsResponse(configStore, runner, "cluster-1");
  assert.equal(commands.length, 10, "Problems reuses the lists Overview just fetched");
});

test("overview aggregates only the namespaces left in an exclusion scope", async () => {
  clearAggregateSourceCache();
  const commands = [];
  const configStore = {
    load: () => ({ settings: { kubectlPath: "kubectl" }, clusters: [{ id: "cluster-1" }] }),
    getCluster: () => ({ id: "cluster-1" }),
  };
  const runner = {
    async runJson(command) {
      commands.push(command.args);
      if (command.args[1] === "pods") {
        return {
          items: ["tools", "default", "new"].map((namespace) => ({ metadata: { name: "api", namespace }, status: { phase: "Running" } })),
        };
      }
      if (command.args[1] === "namespaces") return { items: ["tools", "default", "new", "empty"].map((name) => ({ metadata: { name } })) };
      if (command.args[1] === "nodes") return { items: [{ metadata: { name: "node" } }] };
      return { items: [] };
    },
  };
  const response = await buildOverviewResponse(configStore, runner, "cluster-1", ["!tools", "!default"]);
  assert.equal(response.summary.podsTotal, 1);
  assert.equal(response.summary.nodesTotal, 1);
  assert.equal(response.clusterProfile.namespaces, 2, "includes empty namespaces");
  const podCalls = commands.filter((args) => args[1] === "pods");
  assert.equal(podCalls.length, 1);
  assert.ok(podCalls[0].includes("-A"));
  const all = await buildOverviewResponse(configStore, runner, "cluster-1", ["all"]);
  assert.equal(all.summary.podsTotal, 3, "the shared source stays unfiltered");
});

test("Overview and Problems share a pending list but only the last reader can cancel it", async () => {
  const { loadAggregateSource } = require("../dist/main/backend/cache/aggregateSourceCache");
  const source = { clusterId: "shared", resource: "pods", namespace: "all" };
  const first = new AbortController(),
    second = new AbortController();
  const gate = Promise.withResolvers();
  let upstream;
  const a = loadAggregateSource(
    source,
    (signal) => {
      upstream = signal;
      return gate.promise;
    },
    first.signal,
  );
  const b = loadAggregateSource(source, () => assert.fail("duplicate LIST"), second.signal);
  await Promise.resolve();
  first.abort();
  await assert.rejects(a, { name: "AbortError" });
  assert.equal(upstream.aborted, false);
  gate.resolve(["live"]);
  assert.deepEqual(await b, ["live"]);
  clearAggregateSourceCache("shared");
  const hanging = loadAggregateSource(
    source,
    (signal) =>
      new Promise((_, reject) => {
        upstream = signal;
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
    second.signal,
  );
  await Promise.resolve();
  assert.equal(upstream.aborted, false);
  second.abort();
  await assert.rejects(hanging, { name: "AbortError" });
  assert.equal(upstream.aborted, true);
  assert.deepEqual(await loadAggregateSource(source, async () => ["fresh"]), ["fresh"]);
  clearAggregateSourceCache("shared");
});

test("a previous Watch revision, failed read or cleared generation cannot populate the next panel", async () => {
  const { loadAggregateSource } = require("../dist/main/backend/cache/aggregateSourceCache");
  const lifetime = new AbortController();
  const source = { clusterId: "isolated", resource: "pods", namespace: "all", revision: "w/1", lifetime: lifetime.signal };
  const old = Promise.withResolvers();
  const pending = loadAggregateSource(source, () => old.promise);
  const newer = { ...source, revision: "w/2" };
  assert.deepEqual(await loadAggregateSource(newer, async () => ["new"]), ["new"]);
  old.resolve(["old"]);
  await pending;
  assert.deepEqual(await loadAggregateSource(newer, () => assert.fail("lost newer value")), ["new"]);
  const next = { ...newer, lifetime: new AbortController().signal };
  await assert.rejects(
    loadAggregateSource(next, async () => {
      throw new Error("forbidden");
    }),
    /forbidden/,
  );
  assert.deepEqual(await loadAggregateSource(next, async () => ["other"]), ["other"]);
  const gate = Promise.withResolvers();
  const reading = loadAggregateSource(source, () => gate.promise);
  clearAggregateSourceCache(source.clusterId);
  gate.resolve(["stale"]);
  await reading;
  assert.deepEqual(await loadAggregateSource(source, async () => ["fresh"]), ["fresh"]);
  lifetime.abort();
  await assert.rejects(
    loadAggregateSource(source, () => assert.fail("disconnected")),
    { name: "AbortError" },
  );
  clearAggregateSourceCache(source.clusterId);
});

test("capacity keeps pool labels with more than twelve distinct values", () => {
  const nodes = Array.from({ length: 24 }, (_, i) => ({ uid: `n-${i}`, name: `worker-${i}`, status: "Ready", labels: { "example.com/pool": `test-${i}`, "example.com/serial": String(i) } }));
  const result = buildOverviewSnapshot("cluster-1", ["all"], { nodes, pods: [], deployments: [], statefulsets: [], daemonsets: [], events: [], persistentvolumeclaims: [] }, []);
  assert.equal(result.capacity.views.find((v) => v.key === "label:example.com/pool").groups.length, 24);
  assert.ok(!result.capacity.views.some((v) => v.key === "label:example.com/serial"));
});

test("Overview distinguishes ready old DaemonSet pods from a complete rollout", () => {
  const { daemonSetSummary } = require("../dist/main/backend/resources/normalizers/workload.js");
  for (const [strategy, updated, progressing] of [
    ["RollingUpdate", undefined, true],
    ["RollingUpdate", 0, true],
    ["RollingUpdate", 1, true],
    ["RollingUpdate", 3, false],
    ["OnDelete", undefined, false],
  ]) {
    const status = { desiredNumberScheduled: 3, currentNumberScheduled: 3, numberReady: 3, numberAvailable: 3, observedGeneration: 1 };
    if (updated !== undefined) status.updatedNumberScheduled = updated;
    const row = daemonSetSummary({ metadata: { name: "agent", generation: 1 }, spec: { updateStrategy: { type: strategy } }, status });
    const overview = buildOverviewSnapshot("demo", ["all"], { daemonsets: [row] }, []);
    const summary = overview.workloads.find(({ resource }) => resource === "daemonsets");
    assert.equal(row.ready, "3/3");
    assert.equal(row.status, progressing ? "Progressing" : "Available");
    assert.equal(summary.pending, progressing ? 1 : 0);
    assert.equal(overview.verdict.tone, progressing ? "pending" : "success");
  }
});

test("cordoned nodes count consistently in every capacity view", () => {
  const nodes = ["Ready, SchedulingDisabled", "NotReady, SchedulingDisabled", "Ready"].map((status, i) => ({ status, uid: String(i), labels: { "example.com/pool": String(i) } }));
  const snapshot = buildOverviewSnapshot("demo", ["all"], { nodes }, []);
  assert.equal(snapshot.summary.nodesReady, 2);
  assert.equal(snapshot.capacity.views.length, 2);
  for (const view of snapshot.capacity.views)
    assert.equal(
      view.groups.reduce((n, g) => n + g.readyNodes, 0),
      2,
    );
});

test("old ready replicas cannot mask a failed Deployment rollout in Overview or Problems", () => {
  const { deploymentSummary } = require("../dist/main/backend/resources/normalizers/workload.js");
  const { buildProblemRows } = require("../dist/main/backend/problems/problemEngine.js");
  for (const [type, status, reason, tone] of [
    ["Progressing", "False", "ProgressDeadlineExceeded", "danger"],
    ["ReplicaFailure", "True", "FailedCreate", "danger"],
    ["Progressing", "True", "ReplicaSetUpdated", "pending"],
    ["Progressing", "True", "NewReplicaSetAvailable", "success"],
    ["ReplicaFailure", "False", "FailedCreate", "success"],
  ]) {
    const deployment = deploymentSummary({
      metadata: { name: "web", uid: "web-1", namespace: "test", generation: 2 },
      spec: { replicas: 3 },
      status: {
        observedGeneration: 2,
        replicas: 3,
        readyReplicas: 3,
        availableReplicas: 3,
        updatedReplicas: tone === "success" ? 3 : 0,
        conditions: [
          { type: "Available", status: "True" },
          { type, status, reason, message: "fixture" },
        ],
      },
    });
    const snapshot = buildOverviewSnapshot("demo", ["all"], { deployments: [deployment] }, []);
    assert.equal(snapshot.verdict.tone, tone, reason);
    assert.equal(snapshot.workloads.find((y) => y.resource === "deployments")[tone === "success" ? "healthy" : tone], 1);
    const problems = buildProblemRows([], [deployment], [], [], [], 3);
    assert.deepEqual(
      problems.map((p) => [p.reason, p.severity, p.message]),
      tone === "danger" ? [[reason, "Critical", "fixture"]] : [],
    );
  }
});

test("Ready counts exclude completed pods and unsatisfied readiness gates", () => {
  const pods = [
    { phase: "Running", ready: "1/1", podReady: false },
    { phase: "Succeeded", ready: "0/1" },
    { phase: "Running", ready: "1/1", podReady: true },
  ];
  assert.equal(buildOverviewSnapshot("ready", ["all"], { pods }, []).summary.podsReady, 1);
});
