// Bulk delete and node actions, driven through the hook that raises them.
//
// A confirmation remembers the cluster it was raised on. Switching clusters
// drops it, so it cannot be answered against the one now on screen, and a
// drain preview that was already in flight does not come back afterwards. A
// delete that succeeds leaves no error behind: the rows change and that is the
// whole report.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadComponent, mount, React } = require("./helpers/dom.cjs");

const { useBulkResourceActions } = loadComponent("hooks/useBulkResourceActions.ts", {
  "../api": { ApiError: class ApiError extends Error {} },
});

const PODS = { name: "pods", shortNames: "po", apiGroup: "", namespaced: true, kind: "Pod", verbs: "delete" };
const NODES = { name: "nodes", shortNames: "no", apiGroup: "", namespaced: false, kind: "Node", verbs: "delete" };
const POD = { uid: "1", name: "api", namespace: "default" };

async function actions(t, options = {}) {
  const errors = [];
  const reloads = [];
  const state = { cluster: { id: "cluster-a" } };
  const api = {
    bulkResourceAction: options.bulkResourceAction ?? (async () => ({ results: [] })),
    resources: options.resources ?? (async () => ({ items: [] })),
    resourceAction() {
      throw new Error("a bulk action must go out as one request");
    },
  };
  let hook;
  function Harness() {
    hook = useBulkResourceActions({
      api,
      activeCluster: state.cluster,
      resourceDefinitions: [PODS, NODES],
      selectedResource: "pods",
      selectedRow: null,
      selectedNamespaces: ["default"],
      setRows: () => undefined,
      setSelectedRow: () => undefined,
      setError: (error) => {
        errors.push(typeof error === "function" ? error(null) : error);
      },
      reloadResources: async (...args) => {
        reloads.push(args);
      },
      t: (key) => key,
    });
    return null;
  }
  let view;
  await React.act(async () => {
    view = mount(React.createElement(Harness));
  });
  t.after(() => view.unmount());
  return {
    errors,
    reloads,
    state,
    Harness,
    view,
    hook: () => hook,
    switchTo(clusterId) {
      state.cluster = { id: clusterId };
      return React.act(async () => {
        view.update(React.createElement(Harness));
      });
    },
  };
}

test("a delete that succeeds raises no error and reloads the cluster it was confirmed on", async (t) => {
  const calls = [];
  const h = await actions(t, {
    bulkResourceAction: async (...args) => {
      calls.push(args);
      return { results: [{ namespace: "default", name: "api", ok: true }] };
    },
  });
  await React.act(async () => {
    h.hook().requestBulkDelete("pods", [POD]);
  });
  assert.equal(h.hook().bulkDelete.clusterId, "cluster-a");
  await React.act(async () => {
    await h.hook().confirmBulkDelete();
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "cluster-a");
  assert.equal(calls[0][1], "pods");
  assert.equal(calls[0][2], "delete");
  assert.deepEqual(calls[0][3], [{ namespace: "default", name: "api" }]);
  assert.deepEqual(h.reloads, [["cluster-a", "pods", ["default"]]]);
  assert.deepEqual(h.errors.filter(Boolean), []);
});

test("switching clusters drops a confirmation so it cannot be answered on the other one", async (t) => {
  const calls = [];
  const h = await actions(t, {
    bulkResourceAction: async (...args) => {
      calls.push(args);
      return { results: [] };
    },
  });
  await React.act(async () => {
    h.hook().requestBulkDelete("pods", [POD]);
  });
  assert.equal(h.hook().bulkDelete.clusterId, "cluster-a");
  await h.switchTo("cluster-b");
  assert.equal(h.hook().bulkDelete, null);
  await React.act(async () => {
    await h.hook().confirmBulkDelete();
  });
  assert.equal(calls.length, 0);
});

test("a late delete result cannot replace the new cluster table", async (t) => {
  let resolveAction = null;
  const calls = [];
  const h = await actions(t, {
    bulkResourceAction: (...args) => {
      calls.push(args);
      return new Promise((resolve) => {
        resolveAction = resolve;
      });
    },
  });
  await React.act(async () => {
    h.hook().requestBulkDelete("pods", [POD]);
  });
  let confirming;
  React.act(() => {
    confirming = h.hook().confirmBulkDelete();
  });
  assert.equal(calls[0][0], "cluster-a");
  await h.switchTo("cluster-b");
  await React.act(async () => {
    resolveAction({ results: [{ namespace: "default", name: "api", ok: true }] });
    await confirming;
  });
  assert.deepEqual(h.reloads, []);
  assert.deepEqual(h.errors.filter(Boolean), []);
});

test("a late node action cannot reload a previous cluster", async (t) => {
  let resolveAction;
  const calls = [];
  const h = await actions(t, {
    bulkResourceAction: (...args) => {
      calls.push(args);
      return new Promise((resolve) => {
        resolveAction = resolve;
      });
    },
  });
  const node = { uid: "n1", name: "node-a" };
  await React.act(async () => {
    await h.hook().requestNodeAction("cordon", [node]);
  });
  assert.equal(h.hook().nodeActionConfirmation.clusterId, "cluster-a");

  let confirming;
  React.act(() => {
    confirming = h.hook().confirmNodeAction();
  });
  assert.deepEqual(calls, [["cluster-a", "nodes", "cordon", [{ namespace: "_cluster", name: "node-a" }]]]);

  await h.switchTo("cluster-b");
  await React.act(async () => {
    resolveAction({ results: [{ namespace: "_cluster", name: "node-a", ok: true }] });
    await confirming;
  });
  assert.deepEqual(h.reloads, []);
  assert.deepEqual(h.errors.filter(Boolean), []);
});

test("a drain preview for a cluster we left does not come back", async (t) => {
  let resolvePods = null;
  const calls = [];
  const h = await actions(t, {
    resources: (clusterId, resource, namespace) => {
      calls.push({ clusterId, resource, namespace });
      return new Promise((resolve) => {
        resolvePods = resolve;
      });
    },
  });
  const node = { uid: "n1", name: "node-a" };
  let pending;
  React.act(() => {
    pending = h.hook().requestNodeAction("drain", [node]);
  });
  assert.equal(h.hook().nodeActionConfirmation.clusterId, "cluster-a");
  assert.equal(h.hook().nodeActionConfirmation.previewLoading, true);
  assert.deepEqual(calls[0], { clusterId: "cluster-a", resource: "pods", namespace: "all" });
  await h.switchTo("cluster-b");
  assert.equal(h.hook().nodeActionConfirmation, null);
  await React.act(async () => {
    resolvePods({ items: [{ name: "web", namespace: "default", node: "node-a" }] });
    await pending;
  });
  assert.equal(h.hook().nodeActionConfirmation, null, "the preview must not reopen against the cluster now on screen");
});

test("a late resource response cannot write into a different cluster or namespace", async (t) => {
  const { useResourceLoader } = loadComponent("hooks/useResourceLoader.ts", { "../api": { ApiError: class extends Error {} } });
  let load, resolve;
  const writes = [];
  const noop = () => {};
  const api = {
    resources: () =>
      new Promise((r) => {
        resolve = r;
      }),
  };
  function Harness({ id, ns }) {
    load = useResourceLoader({
      api,
      activeCluster: { id },
      resource: "pods",
      namespaces: [ns],
      setRows: (f) => writes.push(f({})),
      setLoading: noop,
      setError: noop,
      setSelectedRow: noop,
      setActiveCluster: noop,
      setUnavailableCluster: noop,
      setNamespaces: noop,
      clearPendingActions: noop,
    });
    return null;
  }
  const render = (id, ns) => React.createElement(Harness, { id, ns });
  const view = mount(render("a", "dev"));
  t.after(() => view.unmount());
  for (const [id, ns] of [
    ["b", "dev"],
    ["b", "prod"],
  ]) {
    const stale = load;
    const pending = load();
    writes.length = 0;
    view.update(render(id, ns));
    resolve({ items: [POD] });
    assert.equal(await pending, false);
    assert.equal(await stale(), false);
    assert.deepEqual(writes, []);
  }
});
