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

test("PVC bulk delete is only offered for Pods visible in the Related filter", (t) => {
  const { RelatedTab } = loadComponent("components/RelatedTab.tsx");
  const requests = [];
  const render = (resourceFilter, omittedCount = 0) =>
    React.createElement(RelatedTab, {
      pod: { name: "data", namespace: "default" },
      sourceResource: "persistentvolumeclaims",
      relatedLinks: [
        { key: "pv", resource: "persistentvolumes", kind: "PersistentVolume", namespace: "_cluster", name: "disk", relation: "bound volume" },
        { ...POD, key: "pod", resource: "pods", kind: "Pod", relation: "mounts this PVC" },
      ],
      resourceFilter,
      omittedCount,
      sources: {},
      errors: [],
      onDeletePods: (rows) => requests.push(rows),
    });
  const view = mount(render("all"));
  t.after(() => view.unmount());
  const action = () => view.first(".related-toolbar button.danger");
  assert.ok(action());
  view.update(render("persistentvolumes"));
  assert.equal(view.first(".related-card strong").textContent, "PersistentVolume/disk");
  assert.ok(!action(), "the filter hides all Pods");
  view.update(render("pods", 3));
  assert.ok(!action(), "the server only returned part of the list");
  assert.match(view.first('[role="status"]').textContent, /3/);
  view.update(render("pods"));
  assert.ok(!view.first('[role="status"]'));
  view.click(action());
  assert.deepEqual(requests, [[{ ...POD, kind: "Pod" }]]);
});

test("returning to PVC Related cannot offer deletion from a previous successful read", async (t) => {
  const { RelatedTab } = loadComponent("components/RelatedTab.tsx");
  const { usePodDrawerResourceLifecycle } = loadComponent("hooks/usePodDrawerResourceLifecycle.ts", { yaml: require("yaml") });
  const reads = [];
  const api = {
    resourceText: async () => "",
    relatedResources: (_cluster, _resource, _namespace, _name, _signal, uid) => new Promise((resolve, reject) => reads.push({ resolve, reject, uid })),
  };
  const pod = { name: "data", namespace: "default", uid: "claim" };
  const resource = "persistentvolumeclaims";
  const requests = [];
  function Drawer({ tab }) {
    const state = usePodDrawerResourceLifecycle({ api, clusterId: "demo", resource, pod, tab, currentObjectKey: "claim" });
    if (tab !== "related") return null;
    return React.createElement(RelatedTab, {
      pod,
      sourceResource: resource,
      relatedLinks: state.relatedLinks,
      omittedCount: state.relatedOmittedCount,
      loading: state.relatedLoading,
      error: state.error,
      errors: state.relatedErrors,
      sources: state.relatedSources,
      resourceFilter: "all",
      onDeletePods: (rows) => requests.push(rows),
    });
  }
  const response = (name) => ({
    items: [{ name, uid: name, namespace: "default", key: name, resource: "pods", kind: "Pod", relation: "mounts this PVC" }],
    omittedCount: 0,
  });
  const view = mount(React.createElement(Drawer, { tab: "related" }));
  t.after(() => view.unmount());
  const action = () => view.first(".related-toolbar button.danger");
  const reopen = () => {
    view.update(React.createElement(Drawer, { tab: "describe" }));
    view.update(React.createElement(Drawer, { tab: "related" }));
  };
  assert.equal(reads[0].uid, pod.uid);
  await React.act(async () => reads.shift().resolve(response("previous")));
  assert.ok(action());
  reopen();
  assert.ok(!action(), "the previous list is unsafe while the refresh is pending");
  await React.act(async () => reads.shift().reject(new Error("timeout")));
  assert.ok(!action(), "the previous list is unsafe after a failed refresh");
  reopen();
  await React.act(async () => reads.shift().resolve(response("current")));
  view.click(action());
  assert.deepEqual(requests, [[{ name: "current", uid: "current", namespace: "default", kind: "Pod" }]]);
});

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
      selectedRow: options.selected ?? null,
      selectedNamespaces: ["default"],
      setRows: options.setRows ?? (() => undefined),
      setSelectedRow: options.setSelectedRow ?? (() => undefined),
      setError: (error) => {
        errors.push(typeof error === "function" ? error(null) : error);
      },
      reloadResources: async (...args) => {
        reloads.push(args);
        if (options.failRefresh) throw Error("reload failed");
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
  assert.deepEqual(calls[0][3], [{ namespace: "default", name: "api", uid: POD.uid }]);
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
  assert.deepEqual(calls, [["cluster-a", "nodes", "cordon", [{ uid: "n1", namespace: "_cluster", name: "node-a" }]]]);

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

test("only confirmed UIDs terminate when a bulk result is partial and refresh fails", async (t) => {
  for (const uid of ["1", "new"]) {
    const selected = { ...POD, uid, phase: "Running" },
      other = { ...POD, uid: "2", name: "other" };
    let rows = { pods: [selected, other] },
      selection = selected;
    const h = await actions(t, {
      selected,
      failRefresh: true,
      setRows: (f) => (rows = f(rows)),
      setSelectedRow: (f) => (selection = typeof f === "function" ? f(selection) : f),
      bulkResourceAction: async () => ({
        results: [
          { name: "api", namespace: "default", ok: uid === "new", error: { message: "conflict" } },
          { name: "other", namespace: "default", ok: true },
        ],
      }),
    });
    await React.act(async () => h.hook().requestBulkDelete("pods", [POD, other]));
    await React.act(async () => h.hook().confirmBulkDelete());
    assert.equal(rows.pods[0], selected);
    assert.equal(selection, selected);
    assert.equal(rows.pods[1].phase, "Terminating");
  }
});

test("scale rejects a cleared field and invalid values but accepts intentional zero", (t) => {
  const { ResourceActionConfirmModal: Modal } = require("./helpers/dom.cjs").loadComponent("components/PodDrawerModals.tsx");
  const submitted = [];
  function Scale() {
    const [value, set] = React.useState("3");
    return React.createElement(Modal, {
      action: "scale",
      clusterId: "c",
      resource: "deployments",
      row: { name: "api", namespace: "foo" },
      replicas: value,
      onReplicasChange: set,
      t: (k) => k,
      onConfirm: () => submitted.push(value),
    });
  }
  const view = mount(React.createElement(Scale));
  t.after(() => view.unmount());
  for (const v of ["", "-1", "0.1", "2147483648", "0", "2"]) {
    view.type(view.first("input"), v);
    view.click(view.first(".primary"));
  }
  assert.deepEqual(submitted, ["0", "2"]);
});

test("node success leaves a failed refresh visible", async (t) => {
  const h = await actions(t, { failRefresh: true, bulkResourceAction: async () => ({ results: [{ namespace: "_cluster", name: "n", ok: true }] }) });
  await React.act(async () => h.hook().requestNodeAction("cordon", [{ uid: "1", name: "n" }]));
  await React.act(async () => h.hook().confirmNodeAction());
  assert.match(h.errors.at(-1).message, /reload failed/);
});

test("drain waits for the preview and late completion cannot reopen a dismissed dialog", async (t) => {
  for (const dismiss of ["closeNodeAction", "clearPendingActions"]) {
    let resolve,
      pending,
      calls = 0;
    const h = await actions(t, {
      resources: () => new Promise((r) => (resolve = r)),
      bulkResourceAction: async () => {
        calls++;
        return { results: [] };
      },
    });
    await React.act(async () => {
      pending = h.hook().requestNodeAction("drain", [{ name: "node", uid: "1" }]);
    });
    await React.act(async () => h.hook().confirmNodeAction());
    assert.equal(calls, 0);
    await React.act(async () => h.hook()[dismiss]());
    await React.act(async () => {
      resolve({ items: [] });
      await pending;
    });
    assert.equal(h.hook().nodeActionConfirmation, null);
  }
});
test("label confirmation sends the original values only for affected keys", async (t) => {
  let sent;
  const h = await actions(t, {
    bulkResourceAction: async (_cluster, _kind, _action, targets) => {
      sent = targets;
      return { results: [] };
    },
  });
  React.act(() => h.hook().requestNodeLabels([{ name: "worker", uid: "u", labels: { pool: "idle", old: "", other: "ignore" } }]));
  await React.act(async () => h.hook().confirmNodeLabels({ set: { pool: "general", added: "true" }, remove: ["old"] }));
  assert.deepEqual(sent[0].labels.expected, { pool: "idle", old: "", added: null });
});

test("drain binds previewed Pod UIDs to each node", async (t) => {
  let sent;
  const h = await actions(t, {
    resources: async () => ({ items: [{ name: "web", uid: "p", node: "a" }] }),
    bulkResourceAction: async (_cluster, _kind, _action, targets) => {
      sent = targets;
      return { results: [] };
    },
  });
  await React.act(async () =>
    h.hook().requestNodeAction("drain", [
      { name: "a", uid: "1" },
      { name: "b", uid: "2" },
    ]),
  );
  await React.act(async () => h.hook().confirmNodeAction());
  assert.deepEqual(
    sent.map((target) => target.podUids),
    [["p"], []],
  );
});

test("failed preview blocks drain", async (t) => {
  let calls = 0;
  const h = await actions(t, {
    resources: async () => {
      throw Error("forbidden");
    },
    bulkResourceAction: async () => {
      calls++;
      return { results: [] };
    },
  });
  await React.act(async () => h.hook().requestNodeAction("drain", [{ name: "node", uid: "1" }]));
  await React.act(async () => h.hook().confirmNodeAction());
  assert.ok(h.hook().nodeActionConfirmation.previewError);
  assert.equal(calls, 0);
});
