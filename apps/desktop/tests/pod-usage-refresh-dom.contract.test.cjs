// The pods table's usage column, driven through the hook that owns the timer.
//
// A watch-driven table is not reloaded while the pods themselves hold still, so
// the usage column would keep whatever the last list happened to catch. The
// refresh reads samples KubeDeck already recorded. It must not turn back into
// a pod list, it must leave a disconnected cluster alone, and an answer that
// arrives after the table is gone must not land on whatever is there now.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createTestScheduler } = require("./helpers/renderer.cjs");
const { loadComponent, mount, React, window: domWindow } = require("./helpers/dom.cjs");

// The aligned interval and the follow-up share one clock per test. The stub
// closes over `clock` so the module can be loaded once.
let clock = null;
const { usePodUsageRefresh } = loadComponent("hooks/usePodUsageRefresh.ts", {
  "../utils/alignedInterval": {
    setAlignedInterval(callback, intervalMs) {
      const id = clock.scheduler.setTimeout(callback, intervalMs);
      return () => clock.scheduler.clearTimeout(id);
    },
  },
});

const ROW = { uid: "1", name: "api", namespace: "default", phase: "Running" };
const OTHER = { uid: "2", name: "other", namespace: "default", phase: "Running" };
const SAMPLE = { namespace: "default", pod: "api", cpu: "250m", memory: "512Mi", cpuMillicores: 250, memoryBytes: 536870912 };

function installClock(t) {
  clock = createTestScheduler();
  const saved = { setTimeout: domWindow.setTimeout, clearTimeout: domWindow.clearTimeout };
  domWindow.setTimeout = clock.scheduler.setTimeout;
  domWindow.clearTimeout = clock.scheduler.clearTimeout;
  t.after(() => {
    domWindow.setTimeout = saved.setTimeout;
    domWindow.clearTimeout = saved.clearTimeout;
  });
}

async function usage(t, options = {}) {
  installClock(t);
  const calls = [];
  const listCalls = [];
  let resolveUsage = null;
  const api = {
    podUsage(...args) {
      calls.push(args);
      if (options.fail) return Promise.reject(new Error("metrics down"));
      if (options.hang)
        return new Promise((resolve) => {
          resolveUsage = resolve;
        });
      return Promise.resolve({ items: options.items ?? [SAMPLE] });
    },
    resources(...args) {
      listCalls.push(args);
      return Promise.resolve({ items: [] });
    },
  };
  const state = {
    rows: options.rows ?? { pods: [ROW, OTHER] },
    connected: options.connected ?? ["cluster-a"],
    resourceTab: options.resourceTab ?? "pods",
    namespaces: options.namespaces ?? ["default"],
    podRowsLoaded: options.podRowsLoaded ?? true,
  };
  const replacements = [];
  function setRows(updater) {
    const next = updater(state.rows);
    replacements.push(next !== state.rows);
    state.rows = next;
  }
  let hookGone = false;
  let view;
  function Harness() {
    usePodUsageRefresh({
      api,
      activeCluster: options.activeCluster === undefined ? { id: "cluster-a" } : options.activeCluster,
      connectedClusterIds: state.connected,
      resourceTab: state.resourceTab,
      selectedNamespaces: state.namespaces,
      podRowsLoaded: state.podRowsLoaded,
      setRows,
    });
    return null;
  }
  await React.act(async () => {
    view = mount(React.createElement(Harness));
  });
  function unmount() {
    if (hookGone) return;
    hookGone = true;
    view.unmount();
  }
  t.after(unmount);
  return {
    calls,
    listCalls,
    replacements,
    state,
    unmount,
    resolveUsage: () => resolveUsage,
    advance: async (ms) => {
      await React.act(async () => {
        clock.advance(ms);
      });
    },
  };
}

test("recorded usage patches the pods on screen and does not reload the list", async (t) => {
  const h = await usage(t, { namespaces: ["kube-system"] });
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.calls[0].slice(0, 2), ["cluster-a", "kube-system"]);
  assert.equal(h.listCalls.length, 0);
  assert.deepEqual(h.replacements, [true]);
  assert.equal(h.state.rows.pods[0].cpuUsage, "250m");
  assert.equal(h.state.rows.pods[0].memoryUsage, "512Mi");
  assert.equal(h.state.rows.pods[0].phase, "Running");
  assert.equal(h.state.rows.pods[1], OTHER, "a pod with no sample stays the same object");

  await h.advance(1_999);
  assert.equal(h.calls.length, 1, "the follow-up waits out its delay");
  await h.advance(1);
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.replacements, [true, false], "the same reading must not hand the table a new array");

  await h.advance(13_000);
  assert.equal(h.calls.length, 3, "the shared interval keeps reading after the follow-up");
  assert.equal(h.replacements.at(-1), false);
  assert.equal(h.listCalls.length, 0);
});

test("several namespaces are read as one scope, and an empty table skips the follow-up", async (t) => {
  const wide = await usage(t, { namespaces: ["tools", "default"] });
  assert.deepEqual(wide.calls[0].slice(0, 2), ["cluster-a", "all"]);
  wide.unmount();

  const waiting = await usage(t, { podRowsLoaded: false });
  assert.equal(waiting.calls.length, 1);
  await waiting.advance(2_000);
  assert.equal(waiting.calls.length, 1, "without rows the short follow-up does not run");
  await waiting.advance(13_000);
  assert.equal(waiting.calls.length, 2, "the interval still runs");
});

test("a disconnected cluster and anything that is not pods are not polled", async (t) => {
  const disconnected = await usage(t, { connected: [] });
  await disconnected.advance(20_000);
  assert.equal(disconnected.calls.length, 0);
  disconnected.unmount();

  const deployments = await usage(t, { resourceTab: "deployments" });
  await deployments.advance(20_000);
  assert.equal(deployments.calls.length, 0);
});

test("a failed read leaves the rows alone", async (t) => {
  const h = await usage(t, { fail: true });
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.replacements, []);
  assert.equal(h.state.rows.pods[0], ROW);
  assert.equal(h.listCalls.length, 0);
});

test("closing the table ignores late usage and stops future reads", async (t) => {
  const h = await usage(t, { hang: true });
  assert.equal(h.calls.length, 1);
  h.unmount();
  await React.act(async () => {
    h.resolveUsage()({ items: [SAMPLE] });
  });
  assert.deepEqual(h.replacements, []);
  assert.equal(h.state.rows.pods[0], ROW);
  await h.advance(20_000);
  assert.equal(h.calls.length, 1, "neither the short follow-up nor the regular refresh survives unmount");
});
test("an older usage reply cannot overwrite a newer sample", async (t) => {
  const h = await usage(t, { hang: true });
  const first = h.resolveUsage();
  await h.advance(2000);
  const second = h.resolveUsage();
  await React.act(async () => second({ items: [{ ...SAMPLE, uid: "1", cpu: "999m", cpuMillicores: 999 }] }));
  await React.act(async () => first({ items: [{ ...SAMPLE, uid: "1" }] }));
  assert.equal(h.state.rows.pods[0].cpuUsage, "999m");
  assert.ok(h.calls[0][2].aborted);
});
