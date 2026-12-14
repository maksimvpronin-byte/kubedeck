// Only the renderer clock is simulated. Each input must travel through the
// local Kubernetes fixture, Go helper, Gateway and WebSocket before replay advances.
const assert = require("node:assert/strict");
const candidate = require("./watch-candidate.cjs");
const { once } = require("node:events");
const { loadTypeScript, createTestScheduler } = require("../apps/desktop/tests/helpers/renderer.cjs");
const { createWatchRefreshCoalescer } = loadTypeScript("hooks/useResourceWatch.ts");
const { applyTableParts } = require("../apps/desktop/dist/shared/tableRows");

module.exports = async ({ tab, api, call, measure, waitUntil, sockets, current }) => {
  let ws = await tab(),
    base;
  const rows = [];
  const start = () => call("/watches", { resource: "pods", namespace: "all" });
  const load = async (full = false) => {
    const data = await call("/resources/pods?forceRefresh=1&namespace=all&tableRows=1" + (full ? "" : "&since=" + base.revision));
    const items = data.items ?? applyTableParts(base, data);
    assert.equal(items.length, api.pods.length);
    base = { items, revision: data.revision, scope: data.scope };
  };
  await measure("initial", async () => {
    await start();
    await load(true);
    await waitUntil(() => api.streams.size === 1, "watch ready");
    console.log("initial LIST", current().lists);
  });
  for (const gap of ["single", "burst", 50, 200, 300, 320, 330, 340, 400, "reconnect"]) {
    for (const variant of ["baseline", "adaptive"]) {
      await measure(variant + "-" + gap, async () => {
        const { scheduler, advance } = createTestScheduler();
        const times = [];
        let full = false,
          needed = false;
        const args = [
          () => {
            times.push(scheduler.now());
            needed = true;
          },
          scheduler.setTimeout,
          scheduler.clearTimeout,
          scheduler.now,
        ];
        const q = variant === "baseline" ? createWatchRefreshCoalescer(...args) : candidate(createWatchRefreshCoalescer, ...args);
        async function advanceTo(t) {
          while (scheduler.now() < t) {
            advance(10);
            if (needed) {
              needed = false;
              await load(full);
              full = false;
            }
          }
        }
        const events = typeof gap === "number" ? Array.from({ length: Math.ceil(60000 / gap) }, (_, i) => i * gap) : gap === "burst" ? [0, 80, 160, 240, 320] : [0];
        for (const [i, t] of events.entries()) {
          await advanceTo(t);
          if (gap === "reconnect") {
            const closed = once(ws, "close");
            ws.close();
            await closed;
            sockets.delete(ws);
            api.change(0);
            ws = await tab();
            await start();
            full = true;
          } else {
            const received = once(ws, "change", { signal: AbortSignal.timeout(6000) });
            api.change(i % api.pods.length);
            await received;
          }
          q.requestRefresh();
        }
        await advanceTo(events.at(-1) + 4000);
        q.stop();
        assert.ok(times.length && times.at(-1) >= events.at(-1));
        const statuses = new Map(base.items.map((r) => [r.name, r.status]));
        for (const p of api.pods) assert.equal(statuses.get(p.metadata.name), p.status.phase);
        const result = { gap, variant, events: events.length, firstMs: times[0], lastMs: times.at(-1) - events.at(-1), refresh: times.length, gateway: current().gatewayCalls, lists: current().lists };
        if (variant === "adaptive") result.extraRequests = result.gateway - rows.at(-1).gateway;
        rows.push(result);
        console.log(JSON.stringify(result));
      });
    }
  }
};
