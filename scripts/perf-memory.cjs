// One isolated Gateway, one Go process and ten independent local APIs.
// Warm up the same scopes in reverse order to exercise retained and evicted bases.
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const { setTimeout: delay } = require("node:timers/promises");
const { ClusterHelper } = require("../apps/desktop/dist/main/backend/clusterClient/helper");
const { WatchManager } = require("../apps/desktop/dist/main/backend/watch/watchManager");
const { applyTableParts } = require("../apps/desktop/dist/shared/tableRows");
const { MAX_REVISION_BYTES, MAX_REVISION_ITEMS } = require("../apps/desktop/dist/main/backend/cache/revisionBudget");
async function memory({ servers, tab, call, waitUntil, pid }) {
  const samples = [],
    windows = [];
  const large = process.argv.includes("--large");
  const start = ClusterHelper.prototype.startObjectWatch,
    list = WatchManager.prototype.listFromApiWatch;
  let helper, manager;
  ClusterHelper.prototype.startObjectWatch = function (...args) {
    helper = this;
    return start.apply(this, args);
  };
  WatchManager.prototype.listFromApiWatch = function (...args) {
    manager = this;
    return list.apply(this, args);
  };
  function footprint(entries) {
    let count = 0,
      bytes = 0;
    for (const value of entries.values()) {
      count += value.count;
      bytes += value.bytes;
    }
    assert.ok(count <= MAX_REVISION_ITEMS && bytes <= MAX_REVISION_BYTES && entries.size <= 8);
    return { count, bytes, slots: entries.size };
  }
  function record(stage, full = 0) {
    global.gc?.();
    const { heapUsed, rss } = process.memoryUsage();
    const raw = footprint(helper.watchBases),
      rows = footprint(manager.cache.tableRows.versions),
      cache = footprint(manager.cache.entries);
    const active = manager.activeCount();
    assert.equal(manager.eventHub.subscriberCount(), active);
    const goKiB = process.platform === "win32" ? null : Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }));
    samples.push({
      stage,
      active,
      full,
      rawBytes: raw.bytes,
      rowBytes: rows.bytes,
      cacheBytes: cache.bytes,
      rawBases: raw.slots,
      rowBases: rows.slots,
      cacheEntries: cache.slots,
      heapKiB: Math.round(heapUsed / 1024),
      nodeKiB: Math.round(rss / 1024),
      goKiB,
    });
  }
  async function read(i, base) {
    const result = await call("/resources/pods?namespace=all&forceRefresh=1&tableRows=1&since=" + (base?.revision ?? ""), undefined, i);
    const items = result.items ?? applyTableParts(base, result);
    const expected = servers[i].pods;
    assert.equal(items.length, expected.length);
    const rows = new Map(items.map((row) => [row.uid, row]));
    for (const pod of expected) assert.equal(rows.get(pod.metadata.uid)?.status, pod.status.phase);
    return { scope: result.scope, revision: result.revision, items, full: Boolean(result.items) };
  }
  try {
    for (const n of [1, 5, 10]) {
      while (windows.length < n) {
        const i = windows.length;
        if (i) await call("/open", {}, i);
        const ws = await tab(i);
        windows.push({ ws, base: await read(i) });
        await waitUntil(() => servers[i].streams.size === 1, "active watch");
        record("opened");
      }
      for (let round = 0; round < 5; round++) {
        let full = 0;
        for (let k = 0; k < n; k++) {
          const i = round % 2 ? k : n - 1 - k;
          const win = windows[i];
          const notice = once(win.ws, "change", { signal: AbortSignal.timeout(6000) });
          servers[i].change(round);
          await notice;
          win.base = await read(i, win.base);
          if (win.base.full) full++;
        }
        record("round-" + round, full);
      }
      await delay(500);
      record("settled");
    }
    await Promise.all(
      windows.map(async ({ ws }, i) => {
        const closed = once(ws, "close");
        ws.close();
        await closed;
        await call("/disconnect", {}, i);
      }),
    );
    windows.length = 0;
    await waitUntil(() => !manager.eventHub.subscriberCount() && servers.every((api) => !api.streams.size), "disconnect");
    assert.equal(manager.activeCount() + helper.watchBases.size + manager.cache.tableRows.size + manager.cache.entries.size, 0);
    record("closed");
    console.table(samples);
    await fs.mkdir("out", { recursive: true });
    const path = "out/pod-memory-" + (large ? "large" : "small") + "-" + Date.now() + ".json";
    await fs.writeFile(path, JSON.stringify({ large, samples }, null, 2));
    console.log(path);
  } finally {
    ClusterHelper.prototype.startObjectWatch = start;
    WatchManager.prototype.listFromApiWatch = list;
  }
}
module.exports = { memory };
