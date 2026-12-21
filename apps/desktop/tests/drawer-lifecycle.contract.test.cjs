// The resource drawer's request lifecycle and remembered tab.
// Split out of renderer-controllers.contract.test.cjs; see
// docs/file-structure-refactor-plan.md, section C.
// A test marked `grep contract` reads a source file and asserts on its text.
// It breaks on a rename and passes through a real regression, so it is a
// placeholder for a behavioural test rather than one. See section C of
// docs/file-structure-refactor-plan.md.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadTypeScript, rendererRoot } = require("./helpers/renderer.cjs");

// grep contract: asserts on source text, not behaviour.
// Stays one, and here is why. Both halves live in App.tsx: that the drawer's
// selection moves in one step rather than two, and that the namespace scope is
// stored per cluster. The scope half is now driven for real in
// namespace-refresh-dom.contract.test.cjs; the atomicity half is a shape of the
// shell's own state, and reaching it means mounting the whole application.
test("App keeps drawer selection atomic and persists namespace scope by cluster", () => {
  const app = fs.readFileSync(path.join(rendererRoot, "App.tsx"), "utf8");
  const persistence = fs.readFileSync(path.join(rendererRoot, "hooks/usePersistUiState.ts"), "utf8");
  assert.match(app, /useState<SelectedResourceTarget \| null>/);
  assert.match(app, /setSelectedTarget\(\{ clusterId: activeCluster\.id, resource, row: selectedRow \}\)/);
  assert.match(app, /cancelResourceNavigation\(\);\s*setSelectedTarget\(\{ clusterId: activeCluster\.id, resource, row: selectedRow \}\)/s);
  assert.doesNotMatch(app, /useState<ResourceRow \| null>\(null\)/);
  assert.doesNotMatch(app, /const \[selectedResource, setSelectedResource\]/);
  assert.match(persistence, /namespaceSelectionVersion: 2/);
  assert.match(persistence, /selectedNamespacesByClusterId/);
  assert.match(persistence, /delete next\.selectedNamespaces/);
  const navigation = fs.readFileSync(path.join(rendererRoot, "hooks/useResourceNavigation.ts"), "utf8");
  assert.match(navigation, /navigationRequestRef\.current !== requestId/);
  assert.match(navigation, /navigationAbortRef\.current\?\.abort\(\)/);
});

test("drawer request generations reject stale responses and reset resource data", () => {
  const model = loadTypeScript("hooks/usePodDrawerResourceLifecycle.ts", {
    "../api": { ApiError: class ApiError extends Error {} },
    "../components/podDrawerHelpers": { isAbortError: () => false },
  });
  const guard = model.createDrawerRequestGuard();
  const yamlRequest = guard.next();
  const describeRequest = guard.next();
  assert.equal(guard.isCurrent(yamlRequest), false);
  assert.equal(guard.isCurrent(describeRequest), true);
  guard.invalidate();
  assert.equal(guard.isCurrent(describeRequest), false);
  assert.deepEqual(model.drawerResourceResetSnapshot(), {
    content: "",
    describeContent: "",
    yamlBaseline: "",
    yamlDraft: "",
    yamlObjectKey: "",
    events: [],
    relatedLinks: [],
    relatedSources: {},
    relatedErrors: [],
    metrics: {},
    serviceEndpoints: null,
    usageHistory: null,
  });

  const firstRow = { uid: "pod-uid", name: "pod-a", namespace: "tools", status: "Running" };
  const refreshedRow = { ...firstRow, status: "Pending", restarts: 2 };
  const identity = model.drawerResourceIdentity("cluster-a", "pods", firstRow);
  assert.equal(model.drawerResourceIdentity("cluster-a", "pods", refreshedRow), identity);
  assert.notEqual(model.drawerResourceIdentity("cluster-b", "pods", refreshedRow), identity);
  assert.notEqual(model.drawerResourceIdentity("cluster-a", "deployments", refreshedRow), identity);
  assert.notEqual(model.drawerResourceIdentity("cluster-a", "pods", { ...refreshedRow, uid: "replacement-uid" }), identity);
  assert.notEqual(model.drawerResourceIdentity("cluster-a", "pods", { ...refreshedRow, name: "pod-b" }), identity);
  assert.notEqual(model.drawerResourceIdentity("cluster-a", "pods", { ...refreshedRow, namespace: "default" }), identity);
  assert.equal(model.drawerResourceIdentity("cluster-a", "pods", null), "");
});

// grep contract: asserts on source text, not behaviour.
// Stays one, and here is why. It is about what does not happen on a refresh -
// no remount, no lost tab, no second request - inside a hook wired to the whole
// drawer. A component that is not remounted looks exactly like one that is, in
// the document.
test("drawer auto-refresh keeps stable lifecycle and YAML uses compact results", () => {
  const lifecycle = fs.readFileSync(path.join(rendererRoot, "hooks/usePodDrawerResourceLifecycle.ts"), "utf8");
  const drawer = fs.readFileSync(path.join(rendererRoot, "components/PodDrawer.tsx"), "utf8");
  const yamlActions = fs.readFileSync(path.join(rendererRoot, "hooks/usePodDrawerYamlActions.ts"), "utf8");
  const yaml = fs.readFileSync(path.join(rendererRoot, "components/YamlTab.tsx"), "utf8");
  const drawerStyles = fs.readFileSync(path.join(rendererRoot, "styles/drawer.css"), "utf8");
  const lightStyles = fs.readFileSync(path.join(rendererRoot, "styles/related-panel.css"), "utf8");

  assert.match(lifecycle, /}, \[currentObjectKey\]\);/);
  assert.doesNotMatch(lifecycle, /}, \[api, clusterId, pod,/);
  assert.match(lifecycle, /tab === "yaml" && yamlObjectKey === currentObjectKey/);
  assert.match(lifecycle, /snapshotObjectKey === currentObjectKey/);
  assert.match(lifecycle, /content: snapshotIsCurrent \? content : ""/);
  assert.match(drawer, /drawerResourceIdentity\(clusterId, resource, pod\)/);
  assert.doesNotMatch(drawer, /<div key=\{currentObjectKey\} className=/);
  assert.match(drawer, /const resolvedInitialTab: DrawerTab = drawerTabs\.includes\(initialTab\) \? initialTab : "summary";/);
  assert.match(yamlActions, /setYamlStatus\(t\("yaml\.dryRunPassed"\)\)/);
  assert.match(yamlActions, /setYamlStatus\(t\("yaml\.applied"\)\)/);
  assert.match(yaml, /className="apply-result" role="status" aria-live="polite"/);
  for (const source of [drawer, yaml, drawerStyles, lightStyles]) {
    assert.doesNotMatch(source, /yaml-operation-output/);
  }
  assert.doesNotMatch(yaml, /Copy output/);
  const tabBody = fs.readFileSync(path.join(rendererRoot, "components/PodDrawerTabBody.tsx"), "utf8");
  assert.match(tabBody, /<ErrorPanel error=\{error\}/);
});

test("the drawer tab is remembered per resource and dropped for kinds that lack it", () => {
  const model = loadTypeScript("utils/workspaceTabs.ts");
  assert.equal(model.drawerTabForResource({}, "pods"), "summary");
  const afterYaml = model.rememberDrawerTab({}, "pods", "yaml");
  assert.equal(model.drawerTabForResource(afterYaml, "pods"), "yaml");
  assert.equal(model.drawerTabForResource(afterYaml, "services"), "summary");
  assert.equal(model.rememberDrawerTab(afterYaml, "pods", "yaml"), afterYaml, "an unchanged tab must not produce a new object");
  assert.equal(model.rememberDrawerTab(afterYaml, "", "yaml"), afterYaml);
  assert.equal(model.drawerTabForResource(model.rememberDrawerTab(afterYaml, "secrets", "secret"), "secrets"), "secret");

  const hook = fs.readFileSync(path.join(rendererRoot, "hooks/useResourceWorkspaceTabs.ts"), "utf8");
  assert.match(hook, /drawerTab: drawerTabForResource\(drawerTabMemory, currentSelectedTarget\.resource\)/);
  assert.match(hook, /drawerTab: drawerTabForResource\(drawerTabMemory, selectedTarget\.resource\)/);

  const app = fs.readFileSync(path.join(rendererRoot, "App.tsx"), "utf8");
  assert.match(app, /rememberResourceDrawerTab\(displayedResourceWorkspaceTab\.resource, drawerTab\);/);

  const drawer = fs.readFileSync(path.join(rendererRoot, "components/PodDrawer.tsx"), "utf8");
  assert.match(drawer, /const resolvedInitialTab: DrawerTab = drawerTabs\.includes\(initialTab\) \? initialTab : "summary";/);
  assert.match(drawer, /useEffect\(\(\) => setTab\(resolvedInitialTab\), \[currentObjectKey, resolvedInitialTab\]\);/);
});

const { loadComponent, mount, React } = require("./helpers/dom.cjs");
const { drawerResourceIdentity, usePodDrawerResourceLifecycle } = loadComponent("hooks/usePodDrawerResourceLifecycle.ts", { yaml: require("yaml"), "../api": { ApiError: class extends Error {} } });
const { usePodDrawerYamlActions } = loadComponent("hooks/usePodDrawerYamlActions.ts", { yaml: require("yaml") });
const manifest = (name) => "apiVersion: v1\nkind: ConfigMap\nmetadata: {name: " + name + ", namespace: test}\n";

async function editorFixture(t, uid, initial, resource = "configmaps") {
  const requests = [];
  const defer = (...args) => new Promise((resolve, reject) => requests.push({ resolve, reject, args }));
  const api = {
    resourceText: (_cluster, _resource, _ns, name, tab, signal, expectedUid) =>
      tab === "yaml" && !api.deferReads ? Promise.resolve(initial ?? manifest(name)) : defer(name, tab, signal, expectedUid),
    dryRunYaml: defer,
    applyYaml: defer,
  };
  let state,
    actions,
    status = "",
    completed = 0;
  const noop = () => {};
  function Probe({ name, tab }) {
    const options = { api, clusterId: "test", resource, pod: { name, namespace: "test", uid }, currentObjectKey: name, tab };
    state = usePodDrawerResourceLifecycle(options);
    actions = usePodDrawerYamlActions({
      ...options,
      ...state,
      t: (k) => k,
      setApplyResult: noop,
      setYamlStatus: (value) => {
        status = value;
      },
      setYamlApplyConfirmOpen: noop,
      onActionComplete: () => {
        completed++;
      },
    });
    return null;
  }
  const el = (name, tab = "yaml") => React.createElement(Probe, { name, tab });
  let view;
  await React.act(async () => {
    view = mount(el("web"));
  });
  t.after(() => view.unmount());
  return {
    api,
    requests,
    get state() {
      return state;
    },
    get status() {
      return status;
    },
    get readOnlyReason() {
      return actions.readOnlyReason;
    },
    get completed() {
      return completed;
    },
    edit: (value) =>
      React.act(() => {
        state.setYamlDraft(value);
        status = "";
      }),
    open: (...args) =>
      React.act(async () => {
        view.update(el(...args));
      }),
    start: (action) => {
      let pending;
      React.act(() => {
        pending = actions[action]("web");
      });
      return pending;
    },
  };
}

test("a late Related failure cannot overwrite the current resource's error", async (t) => {
  const requests = [];
  const api = {
    relatedResources: (_cluster, _resource, _namespace, name, signal) => new Promise((_, reject) => requests.push({ name, signal, reject })),
  };
  function Related({ name }) {
    const pod = { name, namespace: "test", uid: name };
    const currentObjectKey = drawerResourceIdentity("demo", "configmaps", pod);
    const { error } = usePodDrawerResourceLifecycle({ api, clusterId: "demo", resource: "configmaps", pod, tab: "related", currentObjectKey });
    return React.createElement("span", null, error?.message);
  }
  const view = mount(React.createElement(Related, { name: "first" }));
  t.after(() => view.unmount());
  view.update(React.createElement(Related, { name: "second" }));
  assert.deepEqual(
    requests.map((request) => request.name),
    ["first", "second"],
  );
  assert.equal(requests[0].signal.aborted, true);
  await React.act(async () => requests[1].reject(new Error("second unavailable")));
  assert.equal(view.container.textContent, "second unavailable");
  await React.act(async () => requests[0].reject(new Error("first timed out")));
  assert.equal(view.container.textContent, "second unavailable");
});

test("the Service drawer scopes endpoint reads to the selected UID", async (t) => {
  const uids = [];
  const api = {
    resourceEvents: async () => ({ items: [] }),
    serviceEndpoints: async (_cluster, _resource, _namespace, _name, _signal, uid) => {
      uids.push(uid);
      return { items: [], ready: 0, notReady: 0, total: 0, truncated: false };
    },
  };
  function Summary({ uid }) {
    const pod = { name: "api", namespace: "default", uid };
    const currentObjectKey = drawerResourceIdentity("demo", "services", pod);
    usePodDrawerResourceLifecycle({ api, clusterId: "demo", resource: "services", pod, tab: "summary", currentObjectKey });
    return null;
  }
  const view = mount(React.createElement(Summary, { uid: "old" }));
  t.after(() => view.unmount());
  await React.act(async () => view.update(React.createElement(Summary, { uid: "current" })));
  assert.deepEqual(uids, ["old", "current"]);
});

test("the Service summary drops stale endpoints when a repeat lookup fails", async (t) => {
  const { ResourceSummary } = loadComponent("components/ResourceSummary.tsx");
  const reads = [];
  const api = {
    resourceEvents: async () => ({ items: [] }),
    resourceText: async () => "",
    serviceEndpoints: () => new Promise((resolve, reject) => reads.push({ resolve, reject })),
  };
  const pod = { uid: "svc-1", name: "api", namespace: "default", clusterIp: "10.96.0.5" };
  const currentObjectKey = drawerResourceIdentity("demo", "services", pod);
  function Drawer({ tab }) {
    const { serviceEndpoints, error } = usePodDrawerResourceLifecycle({ api, clusterId: "demo", resource: "services", pod, tab, currentObjectKey });
    if (tab !== "summary" || error) return null;
    return React.createElement(ResourceSummary, { resource: "services", row: pod, now: 0, serviceEndpoints });
  }
  const el = (tab) => React.createElement(Drawer, { tab });
  const view = mount(el("summary"));
  t.after(() => view.unmount());
  const reopen = async () => {
    await React.act(async () => view.update(el("describe")));
    await React.act(async () => view.update(el("summary")));
  };
  const empty = { items: [], ready: 0, notReady: 0, total: 0, truncated: false };
  await React.act(async () => reads.shift().resolve({ ...empty, items: [{ address: "10.0.0.1", ready: true }], ready: 1, total: 1 }));
  assert.match(view.container.textContent, /10\.0\.0\.1/);

  await reopen();
  assert.doesNotMatch(view.container.textContent, /Ready endpoints|10\.0\.0\.1/);
  await React.act(async () => reads.shift().reject(new Error("403 Forbidden")));
  assert.match(view.container.textContent, /10\.96\.0\.5/);
  assert.doesNotMatch(view.container.textContent, /Ready endpoints|10\.0\.0\.1/);
  assert.ok(!view.first('[aria-label="Service endpoints"]'));

  await reopen();
  await React.act(async () => reads.shift().resolve(empty));
  assert.match(view.container.textContent, /No endpoints back this service/);
});

test("Pod history clears on a failed refresh and recovers on the next tick", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const reads = [];
  const api = {
    resourceEvents: async () => ({ items: [] }),
    usageHistory: () => new Promise((resolve, reject) => reads.push({ resolve, reject })),
  };
  const pod = { name: "web", namespace: "default", uid: "web-1" };
  const currentObjectKey = drawerResourceIdentity("demo", "pods", pod);
  let history;
  function Summary() {
    history = usePodDrawerResourceLifecycle({ api, clusterId: "demo", resource: "pods", pod, tab: "summary", currentObjectKey }).usageHistory;
    return null;
  }
  const view = mount(React.createElement(Summary));
  t.after(() => view.unmount());
  const sample = { points: [{ start: 0 }] };
  await React.act(async () => reads.shift().resolve(sample));
  assert.equal(history, sample);
  React.act(() => t.mock.timers.tick(15000));
  assert.equal(history, sample);
  await React.act(async () => reads.shift().reject(new Error("history unavailable")));
  assert.equal(history, null);
  React.act(() => t.mock.timers.tick(15000));
  await React.act(async () => reads.shift().resolve({ uid: "replacement", points: [{ start: 30000 }] }));
  assert.equal(history, null, "the selected Pod must not inherit another UID's sample");
  React.act(() => t.mock.timers.tick(15000));
  const fresh = { uid: pod.uid, points: [{ start: 45000 }] };
  await React.act(async () => reads.shift().resolve(fresh));
  assert.equal(history, fresh);
});

test("Summary clears previous warnings when refreshing events fails", async (t) => {
  const { ResourceSummary } = loadComponent("components/ResourceSummary.tsx");
  const reads = [];
  const api = {
    resourceText: async () => "",
    resourceEvents: () => new Promise((resolve, reject) => reads.push({ resolve, reject })),
  };
  const pod = { name: "web", uid: "web-1", namespace: "default" };
  const resource = "deployments";
  const currentObjectKey = drawerResourceIdentity("demo", resource, pod);
  function Drawer({ tab }) {
    const { events, error } = usePodDrawerResourceLifecycle({ api, clusterId: "demo", resource, pod, tab, currentObjectKey });
    return React.createElement(React.Fragment, null, error?.message, tab === "summary" && React.createElement(ResourceSummary, { row: pod, resource, now: 0, events }));
  }
  const el = (tab) => React.createElement(Drawer, { tab });
  const view = mount(el("summary"));
  t.after(() => view.unmount());
  await React.act(async () => reads.shift().resolve({ items: [{ type: "Warning", reason: "FailedCreate" }] }));
  assert.match(view.container.textContent, /FailedCreate/);
  await React.act(async () => view.update(el("describe")));
  await React.act(async () => view.update(el("summary")));
  await React.act(async () => reads.shift().resolve({ targetUid: "other", items: [{ type: "Warning", reason: "WrongObject" }] }));
  assert.doesNotMatch(view.container.textContent, /WrongObject/);
  await React.act(async () => view.update(el("describe")));
  await React.act(async () => view.update(el("summary")));
  assert.doesNotMatch(view.container.textContent, /FailedCreate/);
  await React.act(async () => reads.shift().reject(new Error("events unavailable")));
  assert.match(view.container.textContent, /events unavailable/);
  assert.doesNotMatch(view.container.textContent, /FailedCreate/);
});

test("the Node drawer drops the previous disk reading when a repeat lookup fails", async (t) => {
  const reads = [];
  const api = {
    resourceEvents: async () => ({ items: [] }),
    resourceText: async () => "",
    resourceMetrics: () => new Promise((resolve, reject) => reads.push({ resolve, reject })),
  };
  const pod = { name: "worker", uid: "worker-1" };
  const currentObjectKey = drawerResourceIdentity("demo", "nodes", pod);
  function Drawer({ tab }) {
    const { metrics, error } = usePodDrawerResourceLifecycle({ api, clusterId: "demo", resource: "nodes", pod, tab, currentObjectKey });
    return React.createElement("span", null, metrics.diskUsagePercent, error?.message);
  }
  const el = (tab) => React.createElement(Drawer, { tab });
  const view = mount(el("summary"));
  t.after(() => view.unmount());
  await React.act(async () => reads.shift().resolve({ diskUsagePercent: 15 }));
  assert.equal(view.container.textContent, "15");
  await React.act(async () => view.update(el("describe")));
  await React.act(async () => view.update(el("summary")));
  assert.equal(view.container.textContent, "");
  await React.act(async () => reads.shift().reject(new Error("metrics unavailable")));
  assert.equal(view.container.textContent, "metrics unavailable");
});

test("the Node drawer requests a new disk sample when a node is replaced under the same name", async (t) => {
  const samples = new Map();
  let usage = 15;
  const api = {
    resourceEvents: async () => ({ items: [] }),
    resourceMetrics: async (clusterId, resource, namespace, name, signal, uid) => {
      const key = JSON.stringify([clusterId, name, uid]);
      if (!samples.has(key)) samples.set(key, { diskUsagePercent: usage });
      return samples.get(key);
    },
  };
  function Summary({ uid }) {
    const pod = { name: "worker", uid };
    const currentObjectKey = drawerResourceIdentity("demo", "nodes", pod);
    const { metrics } = usePodDrawerResourceLifecycle({ api, clusterId: "demo", resource: "nodes", pod, tab: "summary", currentObjectKey });
    return React.createElement("span", null, metrics.diskUsagePercent);
  }
  const view = mount(React.createElement(Summary, { uid: "old" }));
  t.after(() => view.unmount());
  await React.act(async () => {});
  assert.equal(view.container.textContent, "15");
  usage = 91;
  await React.act(async () => view.update(React.createElement(Summary, { uid: "new" })));
  assert.equal(view.container.textContent, "91");
});

test("a failed Describe refresh leaves no stale text in the drawer or LLM context", async (t) => {
  const f = await editorFixture(t, "web-uid", "metadata: {name: web, uid: web-uid}");
  await f.open("web", "describe");
  assert.equal(f.requests[0].args[3], "web-uid");
  await React.act(async () => f.requests.shift().resolve("old snapshot"));
  assert.equal(f.state.content, "old snapshot");
  await f.open("web");
  assert.equal(f.state.describeContent, "old snapshot");
  await f.open("web", "describe");
  await React.act(async () => f.requests.shift().reject(new Error("Forbidden")));
  assert.equal(f.state.error.message, "Forbidden");
  assert.equal(f.state.content, "");
  assert.equal(f.state.describeContent, "");
});

test("an aborted Describe read cannot lock a cached YAML editor", async (t) => {
  const f = await editorFixture(t);
  await f.open("web", "describe");
  assert.equal(f.state.loading, true);
  await f.open("web");
  assert.equal(f.requests[0].args[2].aborted, true);
  await React.act(async () => f.requests[0].reject(new Error("obsolete")));
  assert.equal(f.state.loading, false);
  assert.equal(f.state.error, null);
  assert.equal(f.state.yamlDraft, manifest("web"));
});

test("reload and dry-run responses belong to the submitted draft", async (t) => {
  const f = await editorFixture(t);
  f.api.deferReads = true;
  for (const action of ["runYamlDryRun", "reloadYamlFromCluster"]) {
    const pending = f.start(action);
    const newer = manifest("web") + "# " + action;
    f.edit(newer);
    await React.act(async () => {
      f.requests.shift().resolve("server copy");
      await pending;
    });
    assert.equal(f.state.yamlDraft, newer);
    assert.equal(f.status, "");
    assert.equal(f.state.loading, false);
  }
});

test("responses from a previous object cannot update the current YAML or its status", async (t) => {
  for (const action of ["runYamlDryRun", "reloadYamlFromCluster", "applyYaml"]) {
    const f = await editorFixture(t);
    f.api.deferReads = true;
    const pending = f.start(action);
    f.api.deferReads = false;
    await f.open("other");
    await React.act(async () => {
      f.requests.shift().resolve(manifest("web"));
      await pending;
    });
    assert.equal(f.state.yamlDraft, manifest("other"));
    assert.equal(f.state.yamlObjectKey, "other");
    assert.equal(f.status, "");
    assert.equal(f.completed, 0);
  }
});

test("the post-apply read updates the baseline without erasing subsequent edits", async (t) => {
  const f = await editorFixture(t);
  f.api.deferReads = true;
  f.edit(manifest("web") + "# submitted");
  const pending = f.start("applyYaml");
  assert.deepEqual(f.requests[0].args[5], { kind: "ConfigMap", apiVersion: "v1" });
  await React.act(async () => f.requests.shift().resolve("ok"));
  f.edit(manifest("web") + "# later");
  const server = manifest("web") + "# refreshed";
  await React.act(async () => {
    f.requests.shift().resolve(server);
    await pending;
  });
  assert.equal(f.state.yamlBaseline, server);
  assert.equal(f.state.yamlDraft, manifest("web") + "# later");
  assert.equal(f.completed, 1);
});

test("a failed read after Apply locks the old version until a verified reload", async (t) => {
  const doc = (version) => manifest("web").replace("name: web", `name: web, uid: cfg-1, resourceVersion: "${version}"`);
  const f = await editorFixture(t, "cfg-1", doc("17"));
  f.api.deferReads = true;
  const submitted = doc("17") + "data: {value: first}";
  f.edit(submitted);
  const apply = f.start("applyYaml");
  await React.act(async () => f.requests.shift().resolve("configmap/web replaced"));
  await React.act(async () => {
    f.requests.shift().reject(new Error("timeout"));
    await apply;
  });
  assert.equal(f.completed, 1);
  assert.equal(f.state.yamlDraft, submitted);
  assert.equal(f.state.yamlBaseline, submitted);
  assert.equal(f.state.error.message, "timeout");
  assert.equal(f.status, "");
  assert.equal(f.readOnlyReason, "yaml.reloadAfterApply");

  await f.open("web", "describe");
  await f.open("web", "yaml");
  const count = f.requests.length;
  f.start("applyYaml");
  f.start("runYamlDryRun");
  assert.equal(f.requests.length, count, "neither action can reuse the submitted resourceVersion");
  const reload = async (text) => {
    const pending = f.start("reloadYamlFromCluster");
    await React.act(async () => {
      f.requests.pop().resolve(text);
      await pending;
    });
  };
  await reload(doc(""));
  assert.equal(f.readOnlyReason, "yaml.reloadAfterApply");
  assert.equal(f.state.yamlDraft, submitted);
  await reload(doc("18"));
  assert.equal(f.readOnlyReason, "");
  assert.equal(f.state.error, null);
  assert.equal(f.state.yamlBaseline, doc("18"));
  const next = doc("18") + "data: {value: second}";
  f.edit(next);
  const second = f.start("applyYaml");
  const write = f.requests.pop();
  assert.equal(write.args[1], next);
  await React.act(async () => write.resolve("configmap/web replaced"));
  await React.act(async () => {
    f.requests.pop().resolve(doc("19"));
    await second;
  });
  assert.equal(f.status, "yaml.applied");
  assert.equal(f.completed, 2);
  assert.equal(f.state.yamlDraft, doc("19"));
});

test("reload and reset both ask before losing a draft", async (t) => {
  const { YamlTab } = loadComponent("components/YamlTab.tsx", { "./YamlSourceEditor": { YamlSourceEditor: () => null }, yaml: require("yaml") });
  let calls = 0;
  const view = mount(
    React.createElement(YamlTab, {
      yamlDraft: manifest("web"),
      yamlChanged: true,
      editorRef: { current: null },
      candidates: [],
      t: (k) => k,
      onReset: () => {
        calls++;
      },
      onReloadFromCluster: () => {
        calls++;
      },
    }),
  );
  t.after(() => view.unmount());
  for (const selector of ['[aria-label="Reset YAML"]', ".async-action-button"]) {
    const before = calls;
    view.click(view.first(selector));
    assert.equal(calls, before);
    view.click(view.first('[role="alertdialog"] footer button'));
    assert.equal(calls, before);
    view.click(view.first(selector));
    await React.act(async () => view.click(view.first('[role="alertdialog"] button.danger')));
    assert.equal(calls, before + 1);
  }
});

test("comparison rejects replaced objects and clears closed candidates", async (t) => {
  const { mount, loadComponent, React } = require("./helpers/dom.cjs");
  const { ManifestCompare } = loadComponent("components/ManifestCompare.tsx", {
    diff: require("diff"),
    yaml: require("yaml"),
    "./ThemedSelect": { ThemedSelect: ({ onChange }) => React.createElement("button", { id: "pick", onClick: () => onChange("a") }) },
  });
  let uid = "new";
  const api = { resourceText: async () => "kind: ConfigMap\nmetadata: {name: demo, namespace: dev, uid: " + uid + "}\ndata: {key: uniqueValue}" };
  const target = { clusterId: "cluster-a", clusterName: "ONE", id: "a", resource: "configmaps", namespace: "dev", row: { name: "demo", uid: "old" }, status: "ready" };
  const el = (candidates) => React.createElement(ManifestCompare, { current: { label: "current" }, currentYaml: "kind: ConfigMap\nmetadata: {name: other}", api, candidates });
  const v = mount(el([target]));
  t.after(() => v.unmount());
  const pick = () => React.act(async () => v.click(v.first("#pick")));
  await pick();
  assert.match(v.container.textContent, /identity changed/);
  assert.doesNotMatch(v.container.textContent, /uniqueValue/);
  v.update(el([]));
  uid = "old";
  v.update(el([target]));
  await pick();
  assert.match(v.container.textContent, /uniqueValue/);
  v.update(el([]));
  assert.doesNotMatch(v.container.textContent, /uniqueValue/);
  let finish, signal;
  const read = api.resourceText;
  api.resourceText = (...args) =>
    new Promise((resolve) => {
      finish = resolve;
      signal = args.at(-1);
    });
  v.update(el([target]));
  await pick();
  v.update(el([]));
  assert.equal(signal.aborted, true);
  api.resourceText = read;
  v.update(el([target]));
  await pick();
  await React.act(async () => finish((await read()).replace("uniqueValue", "lateValue")));
  assert.match(v.container.textContent, /uniqueValue/);
  assert.doesNotMatch(v.container.textContent, /lateValue/);
});
test("initial YAML, reload and post-apply refresh reject a same-name replacement", async (t) => {
  const doc = (uid) => manifest("web").replace("name: web", "uid: " + uid + ", name: web");
  const initial = await editorFixture(t, "old", doc("new"));
  assert.equal(initial.state.yamlDraft, "");
  assert.ok(initial.state.error);
  for (const action of ["reloadYamlFromCluster", "applyYaml"]) {
    const f = await editorFixture(t, "old", doc("old"));
    f.api.deferReads = true;
    const pending = f.start(action);
    if (action === "applyYaml") await React.act(async () => f.requests.shift().resolve("ok"));
    await React.act(async () => {
      f.requests.shift().resolve(doc("new"));
      await pending;
    });
    assert.equal(f.state.yamlDraft, doc("old"));
    assert.equal(f.state.yamlBaseline, doc("old"));
    assert.ok(f.state.error);
  }
});
test("a replacement blocks Apply across tab changes without losing the draft", async (t) => {
  const original = manifest("web").replace("name: web", "uid: old, name: web");
  const f = await editorFixture(t, "old", original);
  f.api.deferReads = true;
  f.edit(original + "# draft");
  const p = f.start("reloadYamlFromCluster");
  await React.act(async () => {
    f.requests.shift().resolve(original.replace("old", "new"));
    await p;
  });
  await f.open("web", "describe");
  await f.open("web", "yaml");
  assert.equal(f.readOnlyReason, "yaml.replaced");
  assert.equal(f.state.yamlDraft, original + "# draft");
  const count = f.requests.length;
  await f.start("applyYaml");
  assert.equal(f.requests.length, count);
});

test("denied Secret YAML reads clear both copies until a successful reload", async (t) => {
  const doc = manifest("web").replace("ConfigMap", "Secret") + "data: {key: YQ==}\n";
  for (const code of ["UNAUTHORIZED", "FORBIDDEN"]) {
    const f = await editorFixture(t, undefined, doc, "secrets");
    f.api.deferReads = true;
    assert.equal(f.state.yamlDraft, doc);
    const pending = f.start("reloadYamlFromCluster");
    await React.act(async () => {
      f.requests.shift().reject({ code, message: "access denied" });
      await pending;
    });
    assert.equal(f.state.yamlDraft, "");
    assert.equal(f.state.yamlBaseline, "");
    assert.equal(f.readOnlyReason, "yaml.secretAccessDenied");
    const retry = f.start("reloadYamlFromCluster");
    await React.act(async () => {
      f.requests.shift().resolve(doc);
      await retry;
    });
    assert.equal(f.state.yamlDraft, doc);
    assert.equal(f.readOnlyReason, "");
  }
});
