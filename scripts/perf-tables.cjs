// Isolated Gateway CPU benchmark. The cluster-helper integration test covers
// the HTTP watch, disk reads and cancellation independently.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { mergeWatchSnapshot } = require("../apps/desktop/dist/main/backend/clusterClient/watchSnapshot");
const { normalizeWatchRows } = require("../apps/desktop/dist/main/backend/resources/watchRows");
const { normalizeResourceItems } = require("../apps/desktop/dist/main/backend/resources/normalizers");
const { applyNodeMetricsSnapshot } = require("../apps/desktop/dist/main/backend/resources/metrics");
const { ResourceSnapshotCache } = require("../apps/desktop/dist/main/backend/cache/resourceSnapshotCache");
const { applyTableParts, tableKind } = require("../apps/desktop/dist/shared/tableRows");
const runs = 30,
  warmup = 5;
function trial(resource, size) {
  const nodes = resource === "nodes",
    deployments = resource === "deployments";
  const kind = tableKind(resource),
    apiVersion = deployments ? "apps/v1" : "v1";
  function make(i, changed) {
    return {
      apiVersion,
      kind: kind.slice(0, -4),
      metadata: { name: "obj-" + String(i).padStart(5, "0"), uid: "uid-" + i, ...(nodes ? {} : { namespace: "ns" }) },
      spec: nodes ? { unschedulable: changed } : deployments ? { replicas: 3 } : { type: "ClusterIP", clusterIP: "10.0.0.1", ports: [{ port: 80, targetPort: changed ? 8081 : 8080 }] },
      status: nodes
        ? { allocatable: { cpu: "2", memory: "2Gi" }, conditions: [{ type: "Ready", status: "True" }] }
        : deployments
          ? { readyReplicas: changed ? 2 : 1, conditions: [{ type: "Available", status: changed ? "True" : "False" }] }
          : {},
    };
  }
  const items = Array.from({ length: size }, (_, i) => make(i, false));
  const readings = new Map(items.map((item) => [item.metadata.name, { cpu: "500m", memory: "1Gi", cpuPercent: "", memoryPercent: "" }]));
  const modes = ["full", "incremental", "control"];
  const state = modes.map((mode) => {
    const cache = new ResourceSnapshotCache();
    if (mode === "control") {
      // Same cache and versions, with the per-table accounting removed.
      cache.recordRows = () => {};
      const sink = { deltas: 0 };
      cache.counters.forTable = () => sink;
    }
    return { mode, cache, samples: [], base: mergeWatchSnapshot({ apiVersion, kind, revision: "0", items: structuredClone(items) }, undefined, resource).base };
  });

  for (let i = 0; i <= warmup + runs; i++) {
    const index = i % size;

    let reference;
    for (const run of state) {
      const change = { apiVersion, kind, baseRevision: run.base.revision, revision: String(i + 1), items: [make(index, true)] };
      const reuse = run.mode !== "full";
      const start = performance.now();
      const merged = mergeWatchSnapshot(change, run.base, resource);
      const raw = merged.snapshot.items;
      const { rows, recalculated } = reuse ? normalizeWatchRows(resource, raw) : { rows: normalizeResourceItems(resource, raw), recalculated: size };
      if (nodes) applyNodeMetricsSnapshot(readings, rows, reuse);
      run.cache.recordRows("fixture", resource, recalculated);
      const result = run.cache.set("fixture", resource, "all", { kind: "ResourceList", items: rows, rawCount: size });
      const response = run.cache.encodeRows("fixture", resource, "all", run.previous?.revision ?? "", result);
      const ms = performance.now() - start;
      if (i > warmup) run.samples.push(ms);
      const restored = response.items ?? applyTableParts(run.previous, response);
      assert.ok(restored);
      if (i && reuse) assert.equal(recalculated, 1);
      if (reference) assert.deepEqual(restored, reference);
      else reference = restored;
      run.previous = { items: restored, scope: response.scope, revision: response.revision };
      run.base = merged.base;
    }

    state.push(state.shift());
  }
  const totals = state.find((s) => s.mode === "incremental").cache.status().tables[0];
  assert.equal(totals.recalculated, size + warmup + runs);
  assert.equal(totals.deltas, warmup + runs);
  return state.map(({ mode, samples }) => {
    samples.sort((a, b) => a - b);
    return { resource, size, mode, medianMs: +samples[14].toFixed(3), p95Ms: +samples[28].toFixed(3) };
  });
}
function budgets(resource, clusters) {
  const cache = new ResourceSnapshotCache();
  const kind = tableKind(resource);
  const apiVersion = resource === "deployments" ? "apps/v1" : "v1";
  const namespace = resource === "nodes" ? "_cluster" : "all";
  let full = 0,
    delta = 0;
  for (let cycle = 0; cycle < 20; cycle++) {
    const windows = [];
    for (let i = 0; i < clusters; i++) {
      const cluster = "test-" + i;
      const items = Array.from({ length: 300 }, (_, j) => ({
        kind: kind.slice(0, -4),
        apiVersion,
        metadata: { name: "obj-" + j, uid: String(j), ...(resource === "nodes" ? {} : { namespace: "test" }) },
      }));
      const { base } = mergeWatchSnapshot({ kind, apiVersion, items, revision: "a" }, undefined, resource);
      const { rows } = normalizeWatchRows(resource, base.ordered);
      const result = cache.set(cluster, resource, namespace, { kind: "ResourceList", items: rows, rawCount: rows.length });
      windows.push({ cluster, base, first: cache.encodeRows(cluster, resource, namespace, "", result) });
    }
    for (const { cluster, base, first } of windows.reverse()) {
      const changed = mergeWatchSnapshot({ kind, apiVersion, items: [], removed: [(resource === "nodes" ? "" : "test") + "/obj-0"], revision: "b", baseRevision: "a" }, base, resource);
      const { rows, recalculated } = normalizeWatchRows(resource, changed.snapshot.items);
      assert.equal(recalculated, 0);
      const result = cache.set(cluster, resource, namespace, { kind: "ResourceList", items: rows, rawCount: rows.length });
      const next = cache.encodeRows(cluster, resource, namespace, first.revision, result);
      const restored = next.items ?? applyTableParts(first, next);
      assert.deepEqual(restored, normalizeResourceItems(resource, changed.snapshot.items));
      if (next.items) full++;
      else delta++;
    }
    assert.ok(cache.status().rowVersions <= 8);
    cache.clear();
    assert.equal(cache.status().rowVersions + cache.status().entries, 0);
  }
  assert.equal(full, 20 * Math.max(0, clusters - 8));
  return { resource, clusters, cycles: 20, full, delta };
}

async function main() {
  const results = ["deployments", "services", "nodes"].flatMap((resource) => [300, 3000].flatMap((size) => trial(resource, size)));
  const cycles = ["deployments", "services", "nodes"].flatMap((resource) => [1, 5, 10].map((n) => budgets(resource, n)));
  await fs.mkdir("out", { recursive: true });
  const file = "out/table-counters-" + Date.now() + ".json";
  await fs.writeFile(file, JSON.stringify({ runs, warmup, results, cycles }, null, 2));
  console.table(results);
  console.log(file);
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
