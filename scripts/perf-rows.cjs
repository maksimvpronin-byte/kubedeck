// Loaded only by the standalone perf process. No production feature flags.
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const fs = require("node:fs/promises");
const { execFileSync } = require("node:child_process");
const { applyTableParts } = require("../apps/desktop/dist/shared/tableRows");
const { TableRows } = require("../apps/desktop/dist/main/backend/cache/tableRows");
const metrics = require("../apps/desktop/dist/main/backend/resources/metrics");
const watch = require("../apps/desktop/dist/main/backend/clusterClient/watchSnapshot");
const { ClusterHelper } = require("../apps/desktop/dist/main/backend/clusterClient/helper");
const apply = metrics.applyPodMetricsSnapshot;
const baseline = process.argv.includes("--baseline");
let reading;
function instrument(current) {
  if (baseline) watch.isTableSnapshot = () => false;
  function wrap(target, key, field, after) {
    const fn = target[key];
    target[key] = function (...args) {
      const s = current();
      if (!s) return fn.apply(this, args);
      const start = performance.now();
      function finish(value) {
        s[field] = (s[field] ?? 0) + performance.now() - start;
        after?.(s, value, args);
        return value;
      }
      const result = fn.apply(this, args);
      return result instanceof Promise ? result.then(finish) : finish(result);
    };
  }
  wrap(JSON, "parse", "parseMs", (s) => {
    s.parses = (s.parses ?? 0) + 1;
  });
  wrap(metrics, "fetchPodMetrics", "metricsMs");
  wrap(metrics, "applyPodMetricsSnapshot", "enrichMs", (s, _, [snapshot]) => {
    reading = snapshot;
    s.metrics = snapshot?.metrics.size ?? 0;
  });
  wrap(TableRows.prototype, "encode", "compareMs", (s, payload) => {
    s.compared = payload.parts ? payload.rawCount : 0;
    s.sent = payload.items?.length ?? payload.parts.filter((p) => !Array.isArray(p)).length;
    s.transferStart = performance.now();
  });
  const open = ClusterHelper.prototype.openClusterRequest;
  ClusterHelper.prototype.openClusterRequest = async function (...args) {
    const start = performance.now();
    const result = await open.apply(this, args);
    if (args[2] === "/watch-snapshot") result.response.watchStart = start;
    return result;
  };
  wrap(ClusterHelper.prototype, "readItems", "readMs", (s, v, [response]) => {
    if (response.watchStart) {
      s.watchMs = performance.now() - response.watchStart;
      s.objects = v.items.length;
    }
  });
}
function usage(pid) {
  if (process.platform === "win32") return {};
  const [rss, time] = execFileSync("ps", ["-o", "rss=,time=", "-p", String(pid)], { encoding: "utf8" })
    .trim()
    .split(/\s+/);
  return { goKiB: Number(rss), goCpuMs: time.split(":").reduce((v, x) => v * 60 + Number(x), 0) * 1000 };
}
async function run({ api, call, first, tab, startWatch, measure, waitUntil, pid, warmups, runs, normalize, samples }) {
  const size = api.pods.length;
  const bases = [];
  const sorted = [...api.pods].sort((a, b) => {
    const key = (p) => p.metadata.namespace + "/" + p.metadata.name;
    return key(a) < key(b) ? -1 : 1;
  });
  let nextRequest = 0;
  async function refresh(step, count = 0, window = 0) {
    // Keep requests below the shared client-go limiter, even for small lists.
    if (runs > 1) await delay(Math.max(0, nextRequest - performance.now()));
    nextRequest = performance.now() + 55;
    const base = bases[window];
    const since = step === "miss" ? "unknown" : (base?.revision ?? "");
    const payload = await measure(step, async () => {
      if (count) {
        const notices = new Promise((resolve, reject) => {
          let left = count;
          const timer = setTimeout(() => reject(Error("watch timeout")), 10000);
          function changed() {
            if (--left === 0) {
              first.off("change", changed);
              clearTimeout(timer);
              resolve();
            }
          }
          first.on("change", changed);
        });
        for (let i = 0; i < count; i++) api.change(i % 3);
        await notices;
      }
      return call("/resources/pods?forceRefresh=1&namespace=all&tableRows=1&since=" + since);
    });
    const s = samples.at(-1);

    if (s.transferStart) {
      s.transferMs = performance.now() - s.transferStart;
      delete s.transferStart;
    }
    s.nodeKiB = process.memoryUsage().rss / 1024;
    const items = payload.items ?? applyTableParts(base, payload);
    const expected = normalize("pods", sorted);
    apply(reading, expected);
    assert.deepEqual(items, JSON.parse(JSON.stringify(expected)));
    assert.equal(s.lists, 0);
    if (step === "miss" || size > 10000) assert.ok(payload.items);
    if (size > 10000) {
      assert.equal(s.objects, size);
      assert.equal(s.normalized, size);
      assert.equal(payload.revision, undefined);
    }
    if (step === "metrics") assert.equal(items.find((r) => r.name === "pod-000").cpuUsage, api.cpu.get("pod-000"));
    if (size <= 10000 && step !== "prime") {
      if (step === "burst" && s.objects === size) s.overflow = true;
      else assert.equal(s.objects, Math.min(count, 3));
      assert.equal(s.normalized, baseline || s.overflow ? size : Math.min(count, 3));
      assert.equal(s.sent, step === "miss" ? size : count === 20 ? 2 : 1);
    }
    bases[window] = { items, revision: payload.revision, scope: payload.scope };
  }
  await measure("start", startWatch);
  await waitUntil(() => api.streams.size === 1, "watch");
  await refresh("prime");
  if (size > 3000) {
    await refresh("boundary", 1);
    console.log(size, "boundary OK");
    return;
  }
  for (const step of ["single", "burst", "metrics", "miss", "windows"]) {
    let before;
    if (step === "windows") {
      await tab();
      await refresh("prime", 0, 1);
    }
    for (let i = -warmups; i < runs; i++) {
      if (i === 0) before = usage(pid);
      if (step === "metrics") api.cpu.set("pod-000", i % 2 ? "12m" : "11m");
      const start = samples.length;
      await refresh(step, step === "burst" ? 20 : step === "metrics" || step === "miss" ? 0 : 1);
      if (step === "windows") await refresh("peer", 0, 1);
      if (i < 0) samples.splice(start);
    }
    const after = usage(pid);
    const last = samples.at(-1);
    last.goKiB = after.goKiB;
    if (before.goCpuMs !== undefined) last.seriesGoCpuMs = after.goCpuMs - before.goCpuMs;
  }
  console.log(size, "OK");
}
async function report(samples, warmups, runs) {
  const summary = [];
  for (const size of new Set(samples.map((s) => s.size))) {
    for (const step of ["single", "burst", "metrics", "miss", "windows", "peer", "boundary"]) {
      const rows = samples.filter((s) => s.size === size && s.step === step);
      if (!rows.length) continue;
      const p95 = { size, step };
      for (const key of Object.keys(rows[0])) {
        const values = rows
          .map((s) => s[key])
          .filter(Number.isFinite)
          .sort((a, b) => a - b);
        if (values.length) p95[key] = +values[Math.ceil(values.length * 0.95) - 1].toFixed(3);
      }
      summary.push(p95);
    }
  }
  await fs.mkdir("out", { recursive: true });
  const file = "out/pod-rows-" + (baseline ? "baseline" : "incremental") + "-" + Date.now() + ".json";
  await fs.writeFile(file, JSON.stringify({ warmups, runs, summary, samples }, null, 2));
  console.table(summary, ["size", "step", "ms", "nodeCpuMs", "normalized", "sent"]);
  console.log(file);
}
module.exports = { instrument, run, report };
