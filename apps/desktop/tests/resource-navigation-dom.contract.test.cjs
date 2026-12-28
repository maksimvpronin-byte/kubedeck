// Opening a resource from Search, Events or Related, driven through the hook.
//
// The selector narrows only when the scope on screen cannot show the target.
// Narrowing on every jump used to replace "All namespaces" with the target's
// namespace and then remember that. The contract this replaces matched the
// formula in the source, which still passed if that formula was never reached.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadComponent, mount, React } = require("./helpers/dom.cjs");

test("port-forward navigation follows the active language while Kubernetes names stay unchanged", () => {
  const { resourceLabel } = loadComponent("navigation.ts");
  for (const [language, expected] of [
    ["en", "Port Forwards"],
    ["ru", "Пробросы портов"],
  ]) {
    const messages = require(`../src/renderer/locales/${language}.json`);
    const t = (key) => messages[key];
    assert.equal(resourceLabel("port-forwards", t), expected);
    assert.equal(resourceLabel("services", t), "Services");
  }
});

const { useResourceNavigation } = loadComponent("hooks/useResourceNavigation.ts", {
  "../api": { ApiError: class ApiError extends Error {} },
});

const PODS = { name: "pods", shortNames: "po", apiGroup: "", namespaced: true, kind: "Pod", verbs: "list" };
const NODES = { name: "nodes", shortNames: "no", apiGroup: "", namespaced: false, kind: "Node", verbs: "list" };

function pod(name, namespace = "default") {
  return { uid: `uid-${namespace}-${name}`, name, namespace, resource: "pods" };
}

async function navigator(t, options = {}) {
  const selection = [];
  const rowWrites = [];
  const requests = [];
  const gates = [];
  const state = {
    selectedNamespaces: options.selectedNamespaces ?? ["all"],
    rememberedNamespaces: options.rememberedNamespaces ?? [],
    namespace: options.namespace ?? "all",
  };
  const api = {
    resources(clusterId, resource, namespace) {
      requests.push({ clusterId, resource, namespace });
      if (options.hang) return new Promise((resolve) => gates.push(resolve));
      return Promise.resolve({ items: options.items ?? [pod("api")] });
    },
  };
  let hook;
  function Harness() {
    hook = useResourceNavigation({
      api,
      canNavigate: options.canNavigate,
      activeCluster: { id: "cluster-a" },
      resourceTab: "pods",
      selectedTarget: null,
      namespace: state.namespace,
      selectedNamespaces: state.selectedNamespaces,
      rememberedNamespaces: state.rememberedNamespaces,
      resourceDefinitions: [PODS, NODES],
      rows: {},
      setRows: (updater) => {
        rowWrites.push(updater({ pods: [], nodes: [] }));
      },
      setSelectedTarget: options.onTarget ?? (() => undefined),
      setResourceTab: () => undefined,
      setSection: () => undefined,
      setExpandedSections: () => undefined,
      setNamespaceSelection: (next) => {
        selection.push(next);
      },
      setError: options.onError ?? (() => undefined),
    });
    return null;
  }
  let view;
  await React.act(async () => {
    view = mount(React.createElement(Harness));
  });
  t.after(() => view.unmount());
  return {
    selection,
    rowWrites,
    requests,
    gates,
    changeScope: hook.changeNamespaceSelection,
    consumeKeep: hook.consumeKeepSelection,
    open: async (locator) => {
      await React.act(async () => {
        await hook.openResourceLocator(locator);
      });
    },
    // Starts the navigation and returns it still waiting on the list, so a
    // second navigation can overtake the first.
    start(locator) {
      let pending;
      React.act(() => {
        pending = hook.openResourceLocator(locator);
      });
      return pending;
    },
  };
}

test("a scope that already shows the resource is left as it is", async (t) => {
  const nav = await navigator(t);
  await nav.open(pod("api"));
  assert.deepEqual(nav.selection, []);
  assert.equal(nav.requests[0].namespace, "all");
  assert.equal(nav.rowWrites.length, 1);
  assert.equal(nav.rowWrites[0].pods[0].name, "api");
});

test("a scope that cannot show the resource narrows to its namespace", async (t) => {
  const nav = await navigator(t, { selectedNamespaces: ["tools"], namespace: "tools" });
  await nav.open(pod("api"));
  assert.deepEqual(nav.selection, [["default"]]);
  assert.equal(nav.requests[0].namespace, "default");
  assert.equal(nav.rowWrites.length, 1);
});

test("one namespace of a wider selection is not the new selection", async (t) => {
  const nav = await navigator(t, { selectedNamespaces: ["tools", "default"], namespace: "tools,default" });
  await nav.open(pod("api"));
  assert.deepEqual(nav.selection, []);
  assert.equal(nav.requests[0].namespace, "default");
  assert.equal(nav.rowWrites.length, 0, "a lookup of one namespace must not replace a table showing several");
});

test("an exclusion that still covers the resource is kept, and its lookup does not replace the table", async (t) => {
  const nav = await navigator(t, { selectedNamespaces: ["!kube-system"], namespace: "!kube-system" });
  await nav.open(pod("api"));
  assert.deepEqual(nav.selection, []);
  assert.equal(nav.requests[0].namespace, "default");
  assert.equal(nav.rowWrites.length, 0);
});

test("leaving a cluster-scoped view restores the remembered scope when it covers the resource", async (t) => {
  const nav = await navigator(t, { selectedNamespaces: ["_cluster"], rememberedNamespaces: ["all"], namespace: "_cluster" });
  await nav.open(pod("api"));
  assert.deepEqual(nav.selection, [["all"]]);
  assert.equal(nav.requests[0].namespace, "all");
  assert.equal(nav.rowWrites.length, 1);
});

test("leaving a cluster-scoped view narrows a remembered scope that misses the resource", async (t) => {
  const nav = await navigator(t, { selectedNamespaces: ["_cluster"], rememberedNamespaces: ["tools"], namespace: "_cluster" });
  await nav.open(pod("api"));
  assert.deepEqual(nav.selection, [["default"]]);
  assert.equal(nav.requests[0].namespace, "default");
});

test("opening a cluster-scoped resource switches the selector to the cluster", async (t) => {
  const node = { uid: "node-1", name: "node-1", namespace: "", resource: "nodes" };
  const nav = await navigator(t, { items: [node] });
  await nav.open(node);
  assert.deepEqual(nav.selection, ["_cluster"]);
  assert.deepEqual(nav.requests[0], { clusterId: "cluster-a", resource: "nodes", namespace: "_cluster" });
  assert.equal(nav.rowWrites.length, 1);
  assert.equal(nav.rowWrites[0].nodes[0].name, "node-1");
});

test("a list from an earlier navigation cannot replace the table", async (t) => {
  const nav = await navigator(t, { hang: true });
  const first = nav.start(pod("first"));
  const second = nav.start(pod("second"));
  assert.equal(nav.gates.length, 2);
  await React.act(async () => {
    nav.gates[0]({ items: [pod("first")] });
    await first;
  });
  assert.equal(nav.rowWrites.length, 0, "the overtaken list must not land");
  await React.act(async () => {
    nav.gates[1]({ items: [pod("second")] });
    await second;
  });
  assert.equal(nav.rowWrites.length, 1);
  assert.equal(nav.rowWrites[0].pods[0].name, "second");
});

test("the open Pod follows updates by UID and closes on same-name replacement", () => {
  const original = pod("web");
  let selected = { clusterId: "cluster-a", resource: "pods", row: original };
  const drawerDirtyRef = { current: false };
  function Harness({ row }) {
    useResourceNavigation({
      activeCluster: { id: "cluster-a" },
      selectedTarget: selected,
      drawerDirtyRef,
      rows: { pods: [row] },
      setSelectedTarget: (update) => {
        selected = update(selected);
      },
    });
    return null;
  }
  const current = { ...original, phase: "Running" };
  const view = mount(React.createElement(Harness, { row: current }));
  try {
    assert.equal(selected.row, current);
    drawerDirtyRef.current = true;
    view.update(React.createElement(Harness, { row: { ...current, uid: "another" } }));
    assert.equal(selected.row, current);
    drawerDirtyRef.current = false;
    view.update(React.createElement(Harness, { row: { ...current, uid: "another" } }));
    assert.equal(selected, null);
  } finally {
    view.unmount();
  }
});

test("bare Pods use core verbs, not the PodMetrics entry listed before them", () => {
  const { findResourceDefinition, canDeleteResource } = loadComponent("utils/kubeResources.ts");
  const metrics = { ...PODS, apiGroup: "metrics.k8s.io/v1beta1", kind: "PodMetrics", verbs: "get,list" };
  const core = { ...PODS, apiGroup: "v1", verbs: "create,delete,get,list,patch,update,watch" };
  assert.equal(findResourceDefinition([metrics, core], "pods"), core);
  assert.equal(findResourceDefinition([metrics, core], "pods.metrics.k8s.io"), metrics);
  assert.equal(canDeleteResource(findResourceDefinition([metrics, core], "pods")), true);
  assert.equal(canDeleteResource(findResourceDefinition([metrics, core], "pods.metrics.k8s.io")), false);
  assert.equal(canDeleteResource({ ...metrics, verbs: "deletecollection,get,list" }), false);
  assert.equal(canDeleteResource({ ...core, verbs: "[delete get list] all" }), true);
});

test("cluster search passes the destination to the settings guard before changing selection", async (t) => {
  const sections = [];
  let allow;
  const nav = await navigator(t, {
    canNavigate: (proceed, section) => {
      sections.push(section);
      allow = proceed;
    },
  });
  await nav.open(pod("api"));
  assert.deepEqual(sections, ["workloads"]);
  assert.equal(nav.requests.length, 0);
  assert.deepEqual(nav.selection, []);
  await React.act(async () => {
    await allow();
  });
  assert.equal(nav.requests.length, 1);
});

test("search waits for live identity and rejects a replacement", async (t) => {
  const opened = [],
    errors = [];
  const nav = await navigator(t, { onTarget: (v) => v && opened.push(v), onError: (v) => errors.push(v) });
  await nav.open({ ...pod("api"), uid: "previous" });
  assert.deepEqual(opened, []);
  assert.equal(errors[0].code, "PARTIAL_RESULT");
  await nav.open({ ...pod("api"), uid: "search:api" });
  assert.deepEqual(
    opened.map((x) => x.row),
    [pod("api")],
  );
});
test("manual namespace switch invalidates a pending same-resource lookup", async (t) => {
  const opened = [];
  const nav = await navigator(t, { hang: true, onTarget: (v) => v && opened.push(v) });
  const pending = nav.start(pod("api"));
  nav.changeScope("dev");
  await React.act(async () => {
    nav.gates[0]({ items: [pod("api")] });
    await pending;
  });
  assert.deepEqual(nav.selection, ["dev"]);
  assert.equal(nav.consumeKeep(), false);
  assert.deepEqual(opened, []);
  assert.deepEqual(nav.rowWrites, []);
});
