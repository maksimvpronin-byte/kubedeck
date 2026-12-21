// Opening a cluster, run by real React against a fake API.
//
// Reported from a real cluster of ~1700 pods: after a click on a cluster the
// Pods table stayed blank for 3-4 seconds. Opening it, discovering its API and
// loading the first list ran one after another, each its own kubectl process
// with its own credential exchange. Discovery starts after the open succeeds and
// the cluster becomes active without waiting for it - a built-in list such as
// pods does not need it.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadComponent, mount, React, window: domWindow } = require("./helpers/dom.cjs");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const clusterA = { id: "a", displayName: "A", kubeconfigPath: "a.yaml" };
const clusterB = { id: "b", displayName: "B", kubeconfigPath: "b.yaml" };

function harness(t) {
  const calls = [];
  const pending = { definitions: new Map(), opens: new Map() };
  const respond = (map, id) => {
    if (!map.has(id)) map.set(id, deferred());
    return map.get(id);
  };
  class FakeApiClient {
    health = async () => ({ status: "ok" });
    config = async () => ({ clusters: [clusterA, clusterB], settings: {} });
    kubectlStatus = async () => ({ version: { gitVersion: "v1.33.0" } });
    openLastCluster = async () => ({ cluster: null });
    clearResourceCache = async () => ({ cleared: 0 });
    namespaces = async () => ({ items: [] });
    openCluster = (id) => {
      calls.push(`open ${id}`);
      return respond(pending.opens, id).promise;
    };
    resourceDefinitions = (id) => {
      calls.push(`definitions ${id}`);
      return respond(pending.definitions, id).promise;
    };
  }
  const { useClusterController } = loadComponent("hooks/useClusterController.ts", { "../api": { ApiClient: FakeApiClient, ApiError: class ApiError extends Error {} } });
  domWindow.kubedeck = { getBackendAuth: async () => ({ baseUrl: "http://127.0.0.1:1", token: "t" }) };
  t.after(() => {
    delete domWindow.kubedeck;
  });

  const state = {};
  // Stable, like the useState setters the app passes: the controller's effects
  // depend on them.
  const noop = () => {};
  const setSelectedRow = (row) => {
    state.selection = row;
  };
  const clearRows = (rows) => {
    state.rows = rows;
    state.clears = (state.clears ?? 0) + 1;
  };
  const setError = (error) => {
    state.lastError = error;
  };
  const initialSelectedNamespaces = ["all"];
  function Harness() {
    Object.assign(state, useClusterController({ initialSelectedNamespaces, setRows: clearRows, setSelectedRow, setLoading: noop, setError }));
    return null;
  }
  const view = mount(React.createElement(Harness));
  t.after(() => view.unmount());
  return { state, calls, pending, respond };
}

async function settle() {
  for (let i = 0; i < 5; i += 1) await React.act(async () => {});
}

test("discovery waits for a confirmed open but the table does not wait for discovery", async (t) => {
  const { state, calls, respond, pending } = harness(t);
  await settle();
  assert.ok(state.api, "the client is ready");

  let opened;
  await React.act(async () => {
    opened = state.openCluster(clusterA);
  });
  await settle();
  assert.deepEqual(calls, ["open a"]);

  respond(pending.opens, "a").resolve({ cluster: clusterA, namespaces: [{ metadata: { name: "default" } }] });
  await React.act(async () => {
    await opened;
  });
  assert.deepEqual(calls, ["open a", "definitions a"]);
  assert.equal(state.activeCluster?.id, "a", "the cluster is active while discovery is still out");
  assert.deepEqual(state.resourceDefinitions, [], "no definitions yet - and none left over from another cluster");

  respond(pending.definitions, "a").resolve({ items: [{ name: "widgets", kind: "Widget", namespaced: true }] });
  await settle();
  assert.deepEqual(
    state.resourceDefinitions.map((item) => item.name),
    ["widgets"],
  );
});

test("a failed discovery is shown but does not take the opened cluster away", async (t) => {
  const { state, respond, pending } = harness(t);
  await settle();
  let opened;
  await React.act(async () => {
    opened = state.openCluster(clusterA);
  });
  respond(pending.opens, "a").resolve({ cluster: clusterA, namespaces: [] });
  await React.act(async () => {
    await opened;
  });
  respond(pending.definitions, "a").reject(new Error("the server is currently unable to handle the request"));
  await settle();
  assert.equal(state.activeCluster?.id, "a");
  assert.equal(state.unavailableCluster, null);
  assert.match(state.lastError?.message ?? "", /unable to handle the request/);
});

test("definitions that arrive after another cluster was opened are dropped", async (t) => {
  const { state, respond, pending } = harness(t);
  await settle();
  let first;
  await React.act(async () => {
    first = state.openCluster(clusterA);
  });
  respond(pending.opens, "a").resolve({ cluster: clusterA, namespaces: [] });
  await React.act(async () => {
    await first;
  });
  let second;
  await React.act(async () => {
    second = state.openCluster(clusterB);
  });
  respond(pending.opens, "b").resolve({ cluster: clusterB, namespaces: [] });
  await React.act(async () => {
    await second;
  });
  respond(pending.definitions, "a").resolve({ items: [{ name: "from-a", kind: "A", namespaced: true }] });
  respond(pending.definitions, "b").resolve({ items: [{ name: "from-b", kind: "B", namespaced: true }] });
  await settle();
  assert.equal(state.activeCluster?.id, "b");
  assert.deepEqual(
    state.resourceDefinitions.map((item) => item.name),
    ["from-b"],
  );
});
test("disconnecting A after B has opened keeps the new table intact", async (t) => {
  const { state, pending, respond } = harness(t);
  await settle();
  async function open(cluster) {
    respond(pending.opens, cluster.id).resolve({ cluster, namespaces: [] });
    await React.act(async () => {
      await state.openCluster(cluster);
    });
  }
  await open(clusterA);
  const gate = deferred();
  state.api.disconnectCluster = () => gate.promise;
  let disconnect;
  React.act(() => {
    disconnect = state.disconnectCluster(clusterA);
  });
  await open(clusterB);
  const before = state.clears;
  state.selection = "B";
  await React.act(async () => {
    gate.resolve({ ok: true });
    await disconnect;
  });
  assert.equal(state.activeCluster.id, "b");
  assert.equal(state.clears, before);
  assert.equal(state.selection, "B");
  await React.act(async () => {
    await state.disconnectCluster(clusterB);
  });
  assert.deepEqual(state.rows, {});
  assert.equal(state.selection, null);
  assert.equal(state.clears, (before ?? 0) + 1);
});
test("late open updates the rail without stealing selection", async (t) => {
  const { state, pending, respond } = harness(t);
  await settle();
  let a, b;
  const live = [];
  state.api.config = async () => ({ clusters: [clusterA, clusterB], settings: {}, connectedClusterIds: [...live] });
  await React.act(async () => {
    a = state.openCluster(clusterA);
  });
  await React.act(async () => {
    b = state.openCluster(clusterB);
  });
  live.push("b");
  respond(pending.opens, "b").resolve({ cluster: clusterB, namespaces: [] });
  await React.act(async () => b);
  live.push("a");
  respond(pending.opens, "a").resolve({ cluster: clusterA, namespaces: [] });
  await React.act(async () => a);
  assert.deepEqual(state.connectedClusterIds, live);
  assert.equal(state.activeCluster.id, "b");
});
test("disconnect discards pending discovery", async (t) => {
  const { state, pending, respond } = harness(t);
  await settle();
  respond(pending.opens, "a").resolve({ cluster: clusterA, namespaces: [] });
  await React.act(async () => {
    await state.openCluster(clusterA);
  });
  state.api.disconnectCluster = async () => ({ ok: true });
  await React.act(async () => {
    await state.disconnectCluster(clusterA);
  });
  respond(pending.definitions, "a").resolve({ items: [{ name: "late" }] });
  await settle();
  assert.deepEqual(state.resourceDefinitions, []);
});
test("a registry read failure never retries a successful open", async (t) => {
  const { state, pending, respond, calls } = harness(t);
  await settle();
  state.api.config = async () => {
    throw Error("config unavailable");
  };
  respond(pending.opens, "a").resolve({ cluster: clusterA, namespaces: [] });
  await React.act(async () => {
    await state.openCluster(clusterA);
  });
  assert.equal(calls.filter((x) => x === "open a").length, 1);
  assert.equal(state.activeCluster.id, "a");
  assert.equal(state.unavailableCluster, null);
  assert.deepEqual(state.connectedClusterIds, ["a"]);
});

test("partial kubeconfig success disconnects the view without a silent reopen", async (t) => {
  const { state, pending, respond, calls } = harness(t);
  await settle();
  respond(pending.opens, "a").resolve({ cluster: clusterA, namespaces: [] });
  await React.act(async () => {
    await state.openCluster(clusterA);
  });
  await React.act(async () => state.kubeconfigSaved(clusterA, true));
  assert.equal(state.activeCluster, null);
  assert.equal(state.unavailableCluster, null);
  assert.equal(state.lastError.code, "KUBECONFIG_CLEANUP_FAILED");
  assert.equal(calls.filter((x) => x === "open a").length, 1);
});

test("committed removal completes workspace cleanup when config refresh fails", async (t) => {
  const { state } = harness(t);
  await settle();
  state.api.removeCluster = async () => ({ ok: true });
  state.api.config = async () => {
    throw Error("read");
  };
  await React.act(async () => {
    assert.equal(await state.removeCluster(clusterA), true);
  });
  assert.ok(!state.config.clusters.some((x) => x.id === "a"));
  assert.match(state.lastError.message, /removed/i);
});
