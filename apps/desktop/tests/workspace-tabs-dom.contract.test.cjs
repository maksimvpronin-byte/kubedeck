// The resource workspace tabs, driven through the hook that owns them.
//
// This replaces the behavioural half of three grep contracts that read
// useResourceWorkspaceTabs.ts for `if (!closingActiveTab) return;`,
// `if (!pinNextSelectionRef.current) return` and the absence of
// `setNamespaceSelection(tab.namespace)`. A line being present says nothing
// about what happens when a background tab is closed while a drawer is open,
// which is the case those lines exist for.
//
// The hook takes sixteen things from the application and gives back the tab
// list and five actions, so it is driven through a harness component: real
// React, real state, real effects, with the sixteen supplied as fixtures.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadComponent, mount, React } = require("./helpers/dom.cjs");

const { useResourceWorkspaceTabs } = loadComponent("hooks/useResourceWorkspaceTabs.ts", {
  "../api": { ApiClient: class {} },
});

const CLUSTER = { id: "cluster-a", displayName: "prod" };
const OTHER_CLUSTER = { id: "cluster-b", displayName: "stage" };
const podRow = (name, namespace = "default") => ({ uid: `uid-${namespace}-${name}`, name, namespace });

// A harness that calls the hook and hands its result back, plus a record of
// every callback the hook reached for. Nothing is rendered: what is under test
// is a state machine, not markup.
function workspace(t, options = {}) {
  const events = [];
  const state = {
    selectedTarget: null,
    currentSelectedTarget: null,
    activeCluster: CLUSTER,
    clusters: [CLUSTER, OTHER_CLUSTER],
    confirms: true,
    ...options,
  };
  const drawerDirtyRef = { current: false };
  const pinNextSelectionRef = { current: false };
  const api = {
    resources: async (clusterId, resource, namespace) => {
      events.push({ name: "resources", args: [clusterId, resource, namespace] });
      return options.resources ? options.resources(clusterId, resource, namespace) : { items: [podRow("api-server")] };
    },
  };

  let hook;
  function Harness() {
    hook = useResourceWorkspaceTabs({
      api,
      activeCluster: state.activeCluster,
      clusters: state.clusters,
      section: "workloads",
      selectedPod: state.currentSelectedTarget?.row ?? null,
      selectedTarget: state.selectedTarget,
      currentSelectedTarget: state.currentSelectedTarget,
      setSelectedTarget: (value) => events.push({ name: "setSelectedTarget", args: [typeof value === "function" ? "updater" : value] }),
      setSection: (value) => events.push({ name: "setSection", args: [value] }),
      setResourceTab: (value) => events.push({ name: "setResourceTab", args: [value] }),
      setError: (value) => events.push({ name: "setError", args: [value] }),
      // Agreeing runs the move at once, as the application does when nothing
      // would be lost; refusing never runs it.
      confirmDrawerNavigation: (proceed) => {
        events.push({ name: "confirmDrawerNavigation", args: [] });
        return state.confirms ? proceed() : undefined;
      },
      keepCurrentSelection: () => events.push({ name: "keepCurrentSelection", args: [] }),
      disconnectCluster: (cluster) => events.push({ name: "disconnect", args: [cluster.id] }),
      openCluster: async (cluster) => {
        events.push({ name: "openCluster", args: [cluster.id] });
        if (options.openClusterFails) throw new Error("cluster is unreachable");
        state.activeCluster = cluster;
      },
      drawerDirtyRef,
      drawerEditRevision: options.drawerEditRevision,
      pinNextSelectionRef,
    });
    return null;
  }

  const view = mount(React.createElement(Harness));
  t.after(() => view.unmount());

  return {
    events,
    state,
    drawerDirtyRef,
    pinNextSelectionRef,
    hook: () => hook,
    // Selecting a resource is what the table does; the hook watches for it.
    select: async (target) => {
      state.selectedTarget = target;
      state.currentSelectedTarget = target;
      await React.act(async () => view.update(React.createElement(Harness)));
    },
    act: async (run) => {
      await React.act(async () => {
        await run();
      });
    },
    // The hook closes over what it was last rendered with, so a fixture changed
    // between calls has to be handed to it the way the application would.
    rerender: async () => {
      await React.act(async () => view.update(React.createElement(Harness)));
    },
    named: (name) => events.filter((event) => event.name === name),
    tabIds: () => hook.resourceWorkspaceTabs.map((tab) => tab.id),
  };
}

const target = (row, resource = "pods") => ({ clusterId: CLUSTER.id, resource, row });

test("selecting a resource does not pin a tab on its own", async (t) => {
  // A single click opens the drawer and nothing else. The tab is the double
  // click, and the flag is how the table says which one happened.
  const w = workspace(t);
  await w.select(target(podRow("api-server")));

  assert.deepEqual(w.tabIds(), [], "a plain selection leaves no tab behind");
  // The drawer is still shown, as the transient one.
  assert.ok(w.hook().displayedResourceWorkspaceTab, "the drawer is shown without a saved tab");
  assert.equal(w.hook().activeResourceTabId, null);
});

test("returning detached logs cannot discard an edit started during the resource lookup", async (t) => {
  let resolve;
  const w = workspace(t, { resources: () => new Promise((done) => (resolve = done)) });
  const row = podRow("api-server");
  await w.select(target(row));
  const source = w.hook().displayedResourceWorkspaceTab;
  await w.select(target(podRow("other")));
  const results = [];
  const pending = w.hook().openLogsResource(source, new AbortController().signal, (opened) => results.push(opened));
  w.drawerDirtyRef.current = true;
  await w.act(async () => {
    resolve({ items: [row] });
    await pending;
  });
  assert.deepEqual(results, [false]);
  assert.equal(w.drawerDirtyRef.current, true);
  assert.equal(w.named("setSelectedTarget").length, 0);
});

test("a discard confirmation does not cover later edits to the same dirty draft", async (t) => {
  let resolve;
  const drawerEditRevision = { current: 1 };
  const w = workspace(t, { drawerEditRevision, resources: () => new Promise((done) => (resolve = done)) });
  const row = podRow("web");
  await w.select(target(row));
  const source = w.hook().displayedResourceWorkspaceTab;
  w.drawerDirtyRef.current = true;
  const results = [];
  const pending = w.hook().openLogsResource(source, new AbortController().signal, (opened) => results.push(opened));
  drawerEditRevision.current++;
  await w.act(async () => {
    resolve({ items: [row] });
    await pending;
  });
  assert.deepEqual(results, [false]);
  assert.equal(w.drawerDirtyRef.current, true);
});

test("returning logs respects the navigation guard and the original resource identity", async (t) => {
  let row = podRow("api-server");
  const w = workspace(t, { confirms: false, resources: () => ({ items: [row] }) });
  await w.select(target(row));
  const source = w.hook().displayedResourceWorkspaceTab;
  const results = [];
  const open = (signal = new AbortController().signal) => w.hook().openLogsResource(source, signal, (opened) => results.push(opened));
  await w.act(open);
  assert.deepEqual(results, []);
  assert.equal(w.named("resources").length, 0);

  w.state.confirms = true;
  await w.rerender();
  const cancelled = new AbortController();
  cancelled.abort();
  await w.act(() => open(cancelled.signal));
  assert.deepEqual(results, []);
  assert.equal(w.named("resources").length, 0);
  row = { ...row, uid: "replacement" };
  await w.act(open);
  assert.deepEqual(results, [false]);
  assert.equal(w.named("setSelectedTarget").length, 0);

  row = source.row;
  await w.act(open);
  assert.deepEqual(results, [false, true]);
  assert.equal(w.hook().displayedResourceWorkspaceTab.drawerTab, "logs");
  assert.deepEqual(w.tabIds(), []);
  assert.deepEqual(w.named("setSelectedTarget").at(-1).args, [target(row)]);
});

test("the pin flag turns the next selection into a tab, once", async (t) => {
  const w = workspace(t);
  w.pinNextSelectionRef.current = true;
  await w.select(target(podRow("api-server")));

  assert.equal(w.tabIds().length, 1);
  assert.equal(w.pinNextSelectionRef.current, false, "the flag is spent, or every later click would pin too");

  await w.select(target(podRow("cache")));
  assert.equal(w.tabIds().length, 1, "the selection after it is transient again");
});

test("an eleventh tab is refused out loud rather than quietly dropping one", async (t) => {
  const w = workspace(t);
  for (let index = 0; index < 11; index += 1) {
    w.pinNextSelectionRef.current = true;
    await w.select(target(podRow(`pod-${index}`)));
  }

  assert.equal(w.tabIds().length, 10);
  const refusal = w.named("setError").at(-1);
  assert.match(refusal.args[0].message, /10 maximum/);
});

test("closing a background tab leaves the drawer where it is", async (t) => {
  // The case the whole contract exists for. Closing a tab that is not the one
  // being shown must not reach for the selection: the drawer belongs to another
  // tab, or to no tab at all.
  const w = workspace(t);
  w.pinNextSelectionRef.current = true;
  await w.select(target(podRow("api-server")));
  w.pinNextSelectionRef.current = true;
  await w.select(target(podRow("cache")));

  const [background, active] = w.tabIds();
  assert.equal(w.hook().activeResourceTabId, active);

  const before = w.events.length;
  await w.act(() => w.hook().closeResourceTab(background));

  assert.deepEqual(w.tabIds(), [active], "the background tab is gone");
  assert.equal(w.hook().activeResourceTabId, active, "and the shown one is untouched");
  assert.deepEqual(
    w.events.slice(before).map((event) => event.name),
    [],
    "closing a background tab must not touch the selection, the section or the drawer",
  );
});

test("closing the tab being shown moves to the next one and loads it", async (t) => {
  const w = workspace(t);
  w.pinNextSelectionRef.current = true;
  await w.select(target(podRow("api-server")));
  w.pinNextSelectionRef.current = true;
  await w.select(target(podRow("cache")));

  const [first, second] = w.tabIds();
  await w.act(() => w.hook().closeResourceTab(second));

  assert.deepEqual(w.tabIds(), [first]);
  assert.equal(w.hook().activeResourceTabId, first, "the neighbour takes over");
  assert.ok(w.named("resources").length > 0, "and it is loaded rather than assumed still fresh");
});

test("closing the last tab lets go of the selection", async (t) => {
  const w = workspace(t);
  w.pinNextSelectionRef.current = true;
  await w.select(target(podRow("api-server")));

  await w.act(() => w.hook().closeResourceTab(w.tabIds()[0]));

  assert.deepEqual(w.tabIds(), []);
  assert.ok(
    w.named("setSelectedTarget").some((event) => event.args[0] === null),
    "with no tab left there is nothing for the drawer to show",
  );
});

test("an unsaved drawer can refuse to be closed", async (t) => {
  const w = workspace(t, { confirms: false });
  w.pinNextSelectionRef.current = true;
  await w.select(target(podRow("api-server")));

  const id = w.tabIds()[0];
  await w.act(() => w.hook().closeResourceTab(id));

  assert.deepEqual(w.tabIds(), [id], "the tab stays open when the drawer says no");
});

test("activating a tab fetches its own namespace, not whatever is selected now", async (t) => {
  // The tab remembers the namespace it was opened from. Reading the current
  // namespace selector instead would show the wrong list - and changing the
  // selector to match would move the user's view out from under them.
  const w = workspace(t, {
    resources: async () => ({ items: [podRow("worker", "tools")] }),
  });
  w.pinNextSelectionRef.current = true;
  await w.select(target(podRow("worker", "tools")));

  const tab = w.hook().resourceWorkspaceTabs[0];
  w.events.length = 0;
  await w.act(() => w.hook().activateResourceTab(tab));

  assert.deepEqual(w.named("resources")[0].args, ["cluster-a", "pods", "tools"]);
  assert.equal(w.hook().resourceWorkspaceTabs[0].status, "ready");
});

test("a tab whose resource is gone says so instead of showing a stale row", async (t) => {
  const w = workspace(t, { resources: async () => ({ items: [] }) });
  w.pinNextSelectionRef.current = true;
  await w.select(target(podRow("api-server")));

  const tab = w.hook().resourceWorkspaceTabs[0];
  await w.act(() => w.hook().activateResourceTab(tab));

  assert.equal(w.hook().resourceWorkspaceTabs[0].status, "not-found");
  assert.ok(w.named("setSelectedTarget").some((event) => event.args[0] === null));
});

test("a tab whose cluster is gone is marked unavailable and asks for nothing", async (t) => {
  const w = workspace(t);
  w.pinNextSelectionRef.current = true;
  await w.select(target(podRow("api-server")));

  const tab = w.hook().resourceWorkspaceTabs[0];
  w.state.clusters = [];
  await w.rerender();
  w.events.length = 0;
  await w.act(() => w.hook().activateResourceTab(tab));

  assert.equal(w.hook().resourceWorkspaceTabs[0].status, "unavailable");
  assert.deepEqual(w.named("resources"), [], "there is nothing to ask and nobody to ask it");
});

test("removing a cluster takes its tabs and leaves everyone else's", async (t) => {
  const w = workspace(t);
  w.pinNextSelectionRef.current = true;
  await w.select(target(podRow("api-server")));

  await w.act(() => w.hook().removeClusterResourceTabs(OTHER_CLUSTER.id));
  assert.equal(w.tabIds().length, 1, "another cluster's removal is not this cluster's problem");

  await w.act(() => w.hook().removeClusterResourceTabs(CLUSTER.id));
  assert.deepEqual(w.tabIds(), []);
  assert.equal(w.hook().activeResourceTabId, null);
});

test("a tab whose cluster cannot be opened stops loading and says so", async (t) => {
  const w = workspace(t, { openClusterFails: true });
  w.pinNextSelectionRef.current = true;
  await w.select(target(podRow("worker")));

  const tab = w.hook().resourceWorkspaceTabs[0];
  // Another cluster is open by now, so the tab has to open its own.
  w.state.activeCluster = OTHER_CLUSTER;
  await w.rerender();
  w.events.length = 0;
  await w.act(() => w.hook().activateResourceTab(tab));

  assert.equal(w.hook().resourceWorkspaceTabs[0].status, "unavailable", "not left spinning on loading");
  assert.deepEqual(w.named("resources"), [], "nothing is asked of a cluster that did not open");
});

test("a pinned Pod never adopts the UID of a replacement and reflects cluster renames", async (t) => {
  const row = podRow("web-0");
  const w = workspace(t, { resources: async () => ({ items: [{ ...row, uid: "replacement" }] }) });
  w.pinNextSelectionRef.current = true;
  await w.select(target(row));
  w.state.clusters = [{ ...CLUSTER, displayName: "renamed" }];
  await w.rerender();
  assert.equal(w.hook().displayedResourceWorkspaceTab.clusterName, "renamed");
  assert.equal(w.hook().resourceWorkspaceTabs[0].clusterName, "renamed");
  w.events.length = 0;
  await w.act(() => w.hook().activateResourceTab(w.hook().resourceWorkspaceTabs[0]));
  assert.equal(w.hook().resourceWorkspaceTabs[0].status, "not-found");
  assert.equal(
    w.named("setSelectedTarget").some((e) => e.args[0]),
    false,
  );
});

test("closing the final tab ignores a late response even when the client ignores cancellation", async (t) => {
  let resolve;
  const w = workspace(t, {
    resources: () =>
      new Promise((r) => {
        resolve = r;
      }),
  });
  w.pinNextSelectionRef.current = true;
  await w.select(target(podRow("web-0")));
  const tab = w.hook().resourceWorkspaceTabs[0];
  let pending;
  await w.act(() => {
    pending = w.hook().activateResourceTab(tab);
  });
  await w.act(() => w.hook().closeResourceTab(tab.id));
  w.events.length = 0;
  await w.act(async () => {
    resolve({ items: [tab.row] });
    await pending;
  });
  assert.equal(w.hook().resourceWorkspaceTabs.length, 0);
  assert.deepEqual(w.named("setSelectedTarget"), []);
});

test("closing a search result leaves the previously pinned resource intact", async (t) => {
  const w = workspace(t);
  w.pinNextSelectionRef.current = true;
  await w.select(target(podRow("api")));
  const ids = w.tabIds();
  await w.act(() => w.hook().leaveActiveTab());
  await w.select(target(podRow("cache")));
  assert.equal(w.hook().displayedResourceWorkspaceTab.row.name, "cache");
  await w.act(() => w.hook().closeDisplayedResource());
  assert.deepEqual(w.tabIds(), ids);
});
test("leaving a loading pin restores its previous status and ignores a late reply", async (t) => {
  let resolve;
  const w = workspace(t, { resources: () => new Promise((r) => (resolve = r)) });
  w.pinNextSelectionRef.current = true;
  await w.select(target(podRow("web")));
  const tab = w.hook().resourceWorkspaceTabs[0];
  let pending;
  await w.act(() => {
    pending = w.hook().activateResourceTab(tab);
  });
  assert.equal(w.hook().resourceWorkspaceTabs[0].status, "loading");
  await w.act(() => w.hook().leaveActiveTab());
  assert.equal(w.hook().resourceWorkspaceTabs[0].status, "ready");
  await w.act(async () => {
    resolve({ items: [] });
    await pending;
  });
  assert.equal(w.hook().resourceWorkspaceTabs[0].status, "ready");
});

test("removing another cluster does not switch a transient drawer to a pinned tab", async (t) => {
  const w = workspace(t);
  w.pinNextSelectionRef.current = true;
  await w.select(target(podRow("pinned")));
  await w.act(() => w.hook().leaveActiveTab());
  await w.select(target(podRow("transient")));
  await w.act(() => w.hook().removeClusterResourceTabs(OTHER_CLUSTER.id));
  assert.equal(w.hook().activeResourceTabId, null);
  assert.equal(w.hook().displayedResourceWorkspaceTab.row.name, "transient");
});

test("forward completion preserves edits, clean drawers can switch to the sessions", async (t) => {
  const w = workspace(t);
  w.drawerDirtyRef.current = true;
  await w.act(() => w.hook().showStartedForward());
  assert.equal(w.named("setSection").length, 0);
  assert.equal(w.named("setResourceTab").length, 0);
  w.drawerDirtyRef.current = false;
  await w.act(() => w.hook().showStartedForward());
  assert.deepEqual(w.named("setSection").at(-1).args, ["port-forwards"]);
});
test("a dirty drawer can veto disconnect, and close asks only once", async (t) => {
  const w = workspace(t, { confirms: false });
  w.drawerDirtyRef.current = true;
  await w.act(() => w.hook().requestDisconnect(CLUSTER));
  assert.equal(w.named("disconnect").length, 0);
  assert.equal(w.named("setSelectedTarget").length, 0);
  await w.act(() => w.hook().requestDisconnect(OTHER_CLUSTER));
  assert.deepEqual(w.named("disconnect").at(-1).args, [OTHER_CLUSTER.id]);
  w.events.length = 0;
  w.state.confirms = true;
  await w.act(() => w.hook().closeDisplayedResource());
  assert.equal(w.named("confirmDrawerNavigation").length, 1);
  assert.equal(w.named("setSelectedTarget").length, 1);
});
