// Instrument only the isolated benchmark Gateway. Advance its two clocks
// together so each cycle exercises the production sweep and TTL rules.
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { execFileSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { WatchManager } = require("../apps/desktop/dist/main/backend/watch/watchManager");
async function lifecycle({ tab, call, sockets, api, waitUntil, pid }) {
  const original = WatchManager.prototype.listFromApiWatch;
  const { ClusterHelper } = require("../apps/desktop/dist/main/backend/clusterClient/helper");
  const start = ClusterHelper.prototype.startObjectWatch;
  let helper;
  ClusterHelper.prototype.startObjectWatch = function (...args) {
    helper = this;
    return start.apply(this, args);
  };
  let manager;
  WatchManager.prototype.listFromApiWatch = function (...args) {
    manager = this;
    return original.apply(this, args);
  };
  const samples = [];
  let offset = 0;
  const read = async (since = "") => call("/resources/pods?namespace=all&forceRefresh=1&tableRows=1&since=" + since);
  async function cycle() {
    const ws = await tab();
    const full = await read();
    assert.ok(full.revision);
    assert.equal(full.items.length, 300);
    await waitUntil(() => api.streams.size === 1, "upstream start");
    assert.equal(manager.eventHub.subscriberCount(), 1);
    assert.equal(helper.watchBases.size, 1);
    const event = once(ws, "change", { signal: AbortSignal.timeout(6000) });
    api.change(0);
    await event;
    const delta = await read(full.revision);
    assert.equal(delta.baseRevision, full.revision);
    assert.equal(delta.parts.filter((x) => !Array.isArray(x)).length, 1);
    const closed = once(ws, "close");
    ws.close();
    await closed;
    sockets.delete(ws);
    await waitUntil(() => !manager.eventHub.subscriberCount(), "unsubscribe");
  }
  async function soak() {
    const fs = require("node:fs/promises");
    await fs.mkdir("out", { recursive: true });
    const stress = process.argv.includes("--stress");
    const file = (stress ? "out/pod-stress-" : "out/pod-soak-") + Date.now() + ".jsonl";
    const ws = await tab();
    const first = await read();
    await waitUntil(() => api.streams.size === 1, "watch ready");
    let revision = first.revision;
    const started = performance.now();
    const duration = 2 * 60 * 60 * 1000;
    let updates = 0;
    async function record(stage) {
      global.gc?.();
      const { heapUsed, rss } = process.memoryUsage();
      const s = {
        stage,
        updates,
        seconds: Math.round((performance.now() - started) / 1000),
        heapKiB: Math.round(heapUsed / 1024),
        nodeKiB: Math.round(rss / 1024),
        goKiB: process.platform === "win32" ? null : Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" })),
        streams: api.streams.size,
        subscribers: manager.eventHub.subscriberCount(),
        raw: helper.watchBases.size,
        versions: manager.cache.tableRows.size,
        entries: manager.cache.entries.size,
      };
      await fs.appendFile(file, JSON.stringify(s) + "\n");
      console.log(file, stage, s.seconds, updates);
    }
    await record("start");
    let next = 60000;
    while (stress ? updates < 2400 : performance.now() - started < duration || updates < 1430) {
      if (!stress) await delay(5000);
      const event = once(ws, "change", { signal: AbortSignal.timeout(10000) });
      api.change(updates % api.pods.length);
      await event;
      const result = await read(revision);
      if (result.parts) {
        assert.equal(result.baseRevision, revision);
        assert.equal(result.parts.filter((x) => !Array.isArray(x)).length, 1);
      } else assert.equal(result.items.length, api.pods.length);
      revision = result.revision;
      assert.ok(revision);
      updates++;
      if (stress ? updates % 100 === 0 : performance.now() - started >= next) {
        assert.equal(manager.eventHub.subscriberCount(), 1);
        assert.equal(helper.watchBases.size, 1);
        assert.equal(manager.cache.tableRows.size, 1);
        await record("active");
        next = performance.now() + 60000;
      }
    }
    const closed = once(ws, "close");
    ws.close();
    await closed;
    await call("/disconnect", {});
    await waitUntil(() => !api.streams.size && !manager.eventHub.subscriberCount(), "soak disconnect");
    assert.equal(manager.activeCount() + helper.watchBases.size + manager.cache.tableRows.size + manager.cache.entries.size, 0);
    await record("closed");
  }
  try {
    if (process.argv.includes("--soak") || process.argv.includes("--stress")) return await soak();
    for (let i = 1; i <= 20; i++) {
      await cycle();
      if (i === 1) {
        manager.now = manager.cache.now = () => Date.now() + offset;
      }
      offset += 60000;
      manager.sweepIdleWatches();
      assert.equal(manager.activeCount(), 1);
      assert.equal(manager.cache.tableRows.size, 0);
      assert.equal(manager.cache.entries.size, 0);
      offset += 300000;
      manager.sweepIdleWatches();
      await waitUntil(() => !api.streams.size, "upstream stop");
      assert.equal(manager.status().total, 0);
      assert.equal(helper.watchBases.size, 0);
      await delay(50);
      global.gc?.();
      const { heapUsed, rss } = process.memoryUsage();
      const [rssKiB, goCpuTime] =
        process.platform === "win32"
          ? []
          : execFileSync("ps", ["-o", "rss=,time=", "-p", String(pid)], { encoding: "utf8" })
              .trim()
              .split(/\s+/);
      const goKiB = rssKiB ? Number(rssKiB) : null;
      const cpu = process.cpuUsage();
      samples.push({ cycle: i, heapKiB: Math.round(heapUsed / 1024), nodeKiB: Math.round(rss / 1024), goKiB, goCpuTime, nodeCpuMs: (cpu.user + cpu.system) / 1000 });
    }
    console.table(samples);
    if (process.argv.includes("--real-idle")) {
      await cycle();
      const start = Date.now();
      while (api.streams.size && Date.now() - start < 370000) await delay(1000);
      assert.equal(api.streams.size, 0);
      console.log("Idle release ms", Date.now() - start);
    }
    await read();
    await waitUntil(() => api.streams.size === 1, "watch before disconnect");
    await call("/disconnect", {});
    await waitUntil(() => !api.streams.size, "disconnect");
    assert.equal(manager.activeCount(), 0);
    assert.equal(manager.eventHub.subscriberCount(), 0);
    assert.equal(manager.cache.tableRows.size, 0);
    assert.equal(manager.cache.entries.size, 0);
    assert.equal(helper.watchBases.size, 0);
    const fs = require("node:fs/promises");
    await fs.mkdir("out", { recursive: true });
    await fs.writeFile("out/cluster-lifecycle-" + Date.now() + ".json", JSON.stringify({ node: process.version, gc: Boolean(global.gc), samples }, null, 2));
    console.log("Disconnect OK");
  } finally {
    ClusterHelper.prototype.startObjectWatch = start;
    WatchManager.prototype.listFromApiWatch = original;
  }
}
module.exports = { lifecycle };
