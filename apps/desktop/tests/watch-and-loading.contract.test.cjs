// Watch reconnection, event coalescing and the resource loader.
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
const { createTestScheduler, loadTypeScript, rendererRoot } = require("./helpers/renderer.cjs");

function normalizeNamespaceSelectionForTest(value) {
  const raw = Array.isArray(value) ? value : value.split(",");
  const normalized = [...new Set(raw.map((item) => item.trim()).filter(Boolean))];
  if (normalized.includes("_cluster")) return ["_cluster"];
  if (normalized.includes("all") || normalized.length === 0) return ["all"];
  return normalized;
}

function createResourceLoaderHarness(drawerDirtyRef) {
  const batches = [];
  const state = {
    rows: {},
    loading: false,
    error: null,
    clearedPendingActions: 0,
    activeCluster: { id: "cluster-a" },
    unavailableCluster: null,
    namespaces: ["default"],
    cacheClears: 0,
    loadFailure: null,
    loadingChanges: [],
  };
  const setRows = (next) => {
    state.rows = typeof next === "function" ? next(state.rows) : next;
  };
  const model = loadTypeScript("hooks/useResourceLoader.ts", {
    "../utils/errors": {
      asErrorInfo: (error) => ({ code: "FAILED", message: String(error?.message ?? error), rawStderr: "", commandPreview: "" }),
      isAbortError: (error) => error?.name === "AbortError",
    },
    "../utils/kubeResources": {
      normalizeNamespaceSelection: normalizeNamespaceSelectionForTest,
      resourceScopeKey: (clusterId, resource, namespaces) => `${clusterId} ${resource} ${normalizeNamespaceSelectionForTest(namespaces).join(",")}`,
      loadNamespaceResourceBatches: (api, clusterId, resource, namespaces, signal, options) =>
        new Promise((resolve, reject) => {
          batches.push({ clusterId, resource, namespaces: [...namespaces], signal, options, resolve, reject });
        }),
    },
  });
  // The hook runs against the stubbed React of this harness, so it is called
  // through a plain alias and not as a React hook.
  const buildLoader = model.useResourceLoader;
  const load = buildLoader({
    drawerDirtyRef,
    api: {
      clearResourceCache: async () => {
        state.cacheClears += 1;
      },
    },
    activeCluster: { id: "cluster-a" },
    resource: "pods",
    namespaces: ["all"],
    setRows,
    setNamespaces: (next) => {
      state.namespaces = typeof next === "function" ? next(state.namespaces) : next;
    },
    setActiveCluster: (next) => {
      state.activeCluster = typeof next === "function" ? next(state.activeCluster) : next;
    },
    setUnavailableCluster: (next) => {
      state.unavailableCluster = typeof next === "function" ? next(state.unavailableCluster) : next;
    },
    setSelectedRow: () => undefined,
    clearPendingActions: () => {
      state.clearedPendingActions += 1;
    },
    setLoading: (value) => {
      state.loading = value;
      state.loadingChanges.push(value);
    },
    setLoadFailure: (next) => {
      state.loadFailure = typeof next === "function" ? next(state.loadFailure) : next;
    },
    setError: (value) => {
      state.error = value;
    },
  });
  return { load, batches, state };
}

test("a resource permission denial keeps the cluster and other resources available", async () => {
  const previousWindow = global.window;
  global.window = { setTimeout: () => 0, clearTimeout: () => undefined };
  try {
    const { load, batches, state } = createResourceLoaderHarness();
    state.rows.pods = [{ uid: "visible-pod" }];
    const denied = load("cluster-a", "deployments", ["default"]);
    batches[0].reject(new Error('deployments.apps is forbidden: User "reader" cannot list resource "deployments"'));
    assert.equal(await denied, false);
    assert.equal(state.activeCluster.id, "cluster-a");
    assert.equal(state.unavailableCluster, null);
    assert.deepEqual(state.namespaces, ["default"]);
    assert.deepEqual(state.rows.pods, [{ uid: "visible-pod" }]);
    assert.equal(state.cacheClears, 0);
    assert.match(state.error.message, /forbidden/);
    assert.equal(state.loading, false);
  } finally {
    global.window = previousWindow;
  }
});

test("a connection failure still marks the cluster unavailable", async () => {
  const previousWindow = global.window;
  global.window = { setTimeout: () => 0, clearTimeout: () => undefined };
  try {
    const { load, batches, state } = createResourceLoaderHarness();
    const failed = load();
    batches[0].reject(new Error("Unable to connect to the server: connection refused"));
    assert.equal(await failed, false);
    assert.equal(state.activeCluster, null);
    assert.equal(state.unavailableCluster.id, "cluster-a");
    assert.deepEqual(state.rows, {});
    assert.equal(state.cacheClears, 1);
  } finally {
    global.window = previousWindow;
  }
});

test("watch reconnect controller keeps one pending reconnect and stops cleanly", () => {
  const model = loadTypeScript("hooks/useResourceWatch.ts");
  const scheduled = [];
  const cancelled = [];
  const controller = model.createWatchReconnectController(
    (callback, delay) => {
      scheduled.push({ callback, delay });
      return scheduled.length;
    },
    (timer) => cancelled.push(timer),
    25,
  );
  const first = controller.connectionStarted();
  controller.connectionClosed(first, () => undefined);
  controller.connectionClosed(first, () => undefined);
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].delay, 25);
  const second = controller.connectionStarted();
  controller.connectionClosed(first, () => undefined);
  assert.equal(scheduled.length, 1);
  controller.stop();
  assert.deepEqual(cancelled, [1]);
  controller.connectionClosed(second, () => undefined);
  assert.equal(scheduled.length, 1);
});

test("watch events are coalesced with a floor and a ceiling, so a busy cluster neither storms nor freezes", () => {
  const model = loadTypeScript("hooks/useResourceWatch.ts");
  const single = createTestScheduler();
  const quietRuns = [];
  const quiet = model.createWatchRefreshCoalescer(() => quietRuns.push(single.scheduler.now()), single.scheduler.setTimeout, single.scheduler.clearTimeout, single.scheduler.now);

  // A lone event still settles for the debounce and nothing longer.
  quiet.requestRefresh();
  single.advance(model.WATCH_REFRESH_DEBOUNCE_MS - 1);
  assert.deepEqual(quietRuns, []);
  single.advance(1);
  assert.equal(quietRuns.length, 1);

  // An event every 100ms used to reset the settle timer forever: the refresh
  // never ran, and the polling fallback stays off while the socket is healthy.
  const busy = createTestScheduler();
  const busyRuns = [];
  const coalescer = model.createWatchRefreshCoalescer(() => busyRuns.push(busy.scheduler.now()), busy.scheduler.setTimeout, busy.scheduler.clearTimeout, busy.scheduler.now);
  const step = 100;
  for (let tick = 0; tick < 80; tick += 1) {
    coalescer.requestRefresh();
    busy.advance(step);
  }
  assert.ok(busyRuns.length >= 2, `a stream of events must still refresh the table, got ${busyRuns.length} refreshes`);

  for (let index = 1; index < busyRuns.length; index += 1) {
    const gap = busyRuns[index] - busyRuns[index - 1];
    // The floor: a full list load per event burst, not per event.
    assert.ok(gap >= model.WATCH_REFRESH_MIN_INTERVAL_MS, `refreshes ${gap}ms apart are closer than the minimum interval`);
    // The ceiling: the table is never left behind for longer than this.
    assert.ok(gap <= model.WATCH_REFRESH_MAX_WAIT_MS + step, `refreshes ${gap}ms apart leave the table stale past the maximum wait`);
  }

  // Stopping cancels the pending load rather than firing it after teardown.
  coalescer.requestRefresh();
  coalescer.stop();
  const stoppedAt = busyRuns.length;
  busy.advance(model.WATCH_REFRESH_MAX_WAIT_MS * 2);
  assert.equal(busyRuns.length, stoppedAt);
  assert.equal(busy.pending(), 0);
});

test("resource scope key identifies cluster, resource and namespace selection", () => {
  const model = loadTypeScript("utils/kubeResources.ts");
  const scope = (clusterId, resource, namespaces) => [clusterId, resource, namespaces].join("\u0000");
  assert.equal(model.resourceScopeKey("cluster-a", "pods", ["all"]), scope("cluster-a", "pods", "all"));
  assert.equal(model.resourceScopeKey("cluster-a", "pods", "kube-system"), scope("cluster-a", "pods", "kube-system"));
  assert.equal(model.resourceScopeKey("cluster-a", "pods", ["kube-system", "all"]), scope("cluster-a", "pods", "all"));
  assert.equal(model.resourceScopeKey("cluster-a", "pods", [" tools ", "tools", "apps"]), scope("cluster-a", "pods", "tools,apps"));
  assert.equal(model.resourceScopeKey("cluster-a", "nodes", ["_cluster"]), scope("cluster-a", "nodes", "_cluster"));
  assert.notEqual(model.resourceScopeKey("cluster-a", "pods", ["kube-system"]), model.resourceScopeKey("cluster-b", "pods", ["kube-system"]));
});

test("a namespace switch drops the rows of the previous scope before awaiting", async () => {
  const previousWindow = global.window;
  global.window = { setTimeout: () => 0, clearTimeout: () => undefined };
  try {
    const { load, batches, state } = createResourceLoaderHarness();

    const scoped = load("cluster-a", "pods", ["kube-system"]);
    batches[0].resolve([{ items: [{ uid: "pod-kube-system" }] }]);
    assert.equal(await scoped, true);
    assert.deepEqual(state.rows.pods, [{ uid: "pod-kube-system" }]);

    const clearedBefore = state.clearedPendingActions;
    const widened = load("cluster-a", "pods", ["all"]);
    // The table must not keep another namespace on screen while the wide load runs.
    assert.deepEqual(state.rows.pods, []);
    assert.equal(state.clearedPendingActions, clearedBefore + 1, "pending bulk actions of the previous scope must be dropped");
    assert.equal(batches[1].namespaces.length, 1);
    assert.equal(batches[1].namespaces[0], "all");

    batches[1].resolve([{ items: [{ uid: "pod-a" }, { uid: "pod-b" }] }]);
    assert.equal(await widened, true);
    assert.deepEqual(state.rows.pods, [{ uid: "pod-a" }, { uid: "pod-b" }]);
  } finally {
    global.window = previousWindow;
  }
});

test("a silent watch refresh never aborts a running load of the same scope", async () => {
  const previousWindow = global.window;
  global.window = { setTimeout: () => 0, clearTimeout: () => undefined };
  try {
    const { load, batches, state } = createResourceLoaderHarness();

    const widened = load("cluster-a", "pods", ["all"]);
    assert.equal(batches.length, 1);

    assert.equal(await load("cluster-a", "pods", ["all"], true), false);
    assert.equal(await load("cluster-a", "pods", ["all"], true), false);
    assert.equal(batches.length, 1, "silent refreshes must be coalesced instead of restarting the load");
    assert.equal(batches[0].signal.aborted, false, "the running load must survive watch events");

    batches[0].resolve([{ items: [{ uid: "pod-a" }] }]);
    assert.equal(await widened, true);
    assert.deepEqual(state.rows.pods, [{ uid: "pod-a" }]);

    // Coalesced watch events still produce exactly one trailing refresh.
    assert.equal(batches.length, 2);
    assert.deepEqual(batches[1].namespaces, ["all"]);
    batches[1].resolve([{ items: [{ uid: "pod-a" }, { uid: "pod-b" }] }]);
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(state.rows.pods, [{ uid: "pod-a" }, { uid: "pod-b" }]);
    assert.equal(batches.length, 2);
  } finally {
    global.window = previousWindow;
  }
});

test("manual refresh and scope changes still supersede a running load", async () => {
  const previousWindow = global.window;
  global.window = { setTimeout: () => 0, clearTimeout: () => undefined };
  try {
    const { load, batches, state } = createResourceLoaderHarness();

    const stale = load("cluster-a", "pods", ["all"]);
    const manual = load("cluster-a", "pods", ["all"]);
    assert.equal(batches.length, 2);
    assert.equal(batches[0].signal.aborted, true);

    batches[1].resolve([{ items: [{ uid: "pod-a" }] }]);
    assert.equal(await manual, true);
    batches[0].resolve([{ items: [{ uid: "stale" }] }]);
    assert.equal(await stale, false);
    assert.deepEqual(state.rows.pods, [{ uid: "pod-a" }], "a superseded response must never reach the table");

    const switched = load("cluster-a", "pods", ["kube-system"]);
    assert.equal(batches[1].signal.aborted, false);
    assert.equal(batches[2].namespaces[0], "kube-system");
    assert.deepEqual(state.rows.pods, []);
    batches[2].resolve([{ items: [{ uid: "pod-kube-system" }] }]);
    assert.equal(await switched, true);
  } finally {
    global.window = previousWindow;
  }
});

test("the request that turned loading on turns it off, even when a silent refresh superseded it", async () => {
  const previousWindow = global.window;
  global.window = { setTimeout: () => 0, clearTimeout: () => undefined };
  try {
    const { load, batches, state } = createResourceLoaderHarness();

    // An explicit load of one scope, then a silent refresh of another: the
    // explicit one is aborted and is no longer current, and the silent one
    // used to leave the flag alone - so the table said "loading" for good.
    const explicit = load("cluster-a", "pods", ["team-a"]);
    assert.equal(state.loading, true);
    const silent = load("cluster-a", "pods", ["team-b"], true);
    assert.equal(batches[0].signal.aborted, true);
    batches[0].reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    assert.equal(await explicit, false);
    assert.equal(state.loading, true, "the table is still waiting for its rows");

    batches[1].resolve([{ items: [{ uid: "pod-b" }] }]);
    assert.equal(await silent, true);
    assert.equal(state.loading, false);

    // A silent refresh on its own never touches the flag.
    state.loadingChanges.length = 0;
    const quiet = load("cluster-a", "pods", ["team-b"], true);
    batches[2].resolve([{ items: [{ uid: "pod-b" }] }]);
    assert.equal(await quiet, true);
    assert.deepEqual(state.loadingChanges, []);
  } finally {
    global.window = previousWindow;
  }
});

test("a failed load is recorded for its table and cleared by the next success", async () => {
  const previousWindow = global.window;
  global.window = { setTimeout: () => 0, clearTimeout: () => undefined };
  try {
    const { load, batches, state } = createResourceLoaderHarness();

    const failed = load("cluster-a", "deployments", ["team-a"]);
    batches[0].reject(new Error('deployments.apps is forbidden: User "dev" cannot list resource "deployments"'));
    assert.equal(await failed, false);
    assert.equal(state.loadFailure.resource, "deployments");
    assert.equal(state.loadFailure.clusterId, "cluster-a");
    assert.match(state.loadFailure.error.message, /forbidden/);

    const retried = load("cluster-a", "deployments", ["team-a"]);
    batches[1].resolve([{ items: [] }]);
    assert.equal(await retried, true);
    assert.equal(state.loadFailure, null, "an empty list after a success is just empty");
  } finally {
    global.window = previousWindow;
  }
});

test("a failed refresh keeps the last good rows of the same scope, with their age", async () => {
  const previousWindow = global.window;
  global.window = { setTimeout: () => 0, clearTimeout: () => undefined };
  const realNow = Date.now;
  try {
    const { load, batches, state } = createResourceLoaderHarness();
    Date.now = () => 1_000_000;
    const first = load("cluster-a", "pods", ["team-a"]);
    batches[0].resolve([{ items: [{ uid: "pod-a" }] }]);
    assert.equal(await first, true);

    // The VPN drops: the next refresh of the same scope fails.
    Date.now = () => 2_000_000;
    const refresh = load("cluster-a", "pods", ["team-a"]);
    batches[1].reject(new Error("read tcp: connection reset by peer"));
    assert.equal(await refresh, false);
    assert.deepEqual(state.rows.pods, [{ uid: "pod-a" }], "the rows stay on screen");
    assert.equal(state.loadFailure.staleSince, 1_000_000, "marked with when they were read");

    // A refusal does not keep them: access was withdrawn.
    const refused = load("cluster-a", "pods", ["team-a"]);
    batches[2].reject(new Error('pods is forbidden: User "dev" cannot list resource "pods"'));
    assert.equal(await refused, false);
    assert.deepEqual(state.rows.pods, []);
    assert.equal(state.loadFailure.staleSince, undefined);

    // Nor does a failure of another scope: those rows were never this scope's.
    const good = load("cluster-a", "pods", ["team-a"]);
    batches[3].resolve([{ items: [{ uid: "pod-a" }] }]);
    await good;
    const other = load("cluster-a", "pods", ["team-b"]);
    batches[4].reject(new Error("read tcp: connection reset by peer"));
    assert.equal(await other, false);
    assert.deepEqual(state.rows.pods, []);
    assert.equal(state.loadFailure.staleSince, undefined);
  } finally {
    Date.now = realNow;
    global.window = previousWindow;
  }
});

test("resource polling is only a fallback while live watch is unavailable", () => {
  const refresh = loadTypeScript("utils/refresh.ts");
  assert.equal(refresh.shouldPollResources(10, false), true);
  assert.equal(refresh.shouldPollResources(10, true), false);
  assert.equal(refresh.shouldPollResources(0, false), false);

  const watch = fs.readFileSync(path.join(rendererRoot, "hooks/useResourceWatch.ts"), "utf8");
  const app = fs.readFileSync(path.join(rendererRoot, "App.tsx"), "utf8");
  assert.match(watch, /backendReady && socketReady/);
  assert.match(watch, /nextSocket\.onopen/);
  assert.match(watch, /return watchHealthy/);
  assert.match(app, /const watchHealthy = useResourceWatch\(/);
  assert.match(app, /shouldPollResources\(intervalSeconds, watchHealthy\)/);
});

// grep contract: asserts on source text, not behaviour.
// Stays one, and here is why. It is an absence spread over three effects: a
// disconnected cluster must not be listed, polled, or fallen back to. Work that
// never happens leaves nothing behind, and the effects belong to the shell.
test("a disconnected cluster is left alone, including by the polling fallback", () => {
  const app = fs.readFileSync(path.join(rendererRoot, "App.tsx"), "utf8");
  const rail = fs.readFileSync(path.join(rendererRoot, "components/ClusterRail.tsx"), "utf8");

  // Polling exists for when watches are down. Disconnecting takes them down on
  // purpose, so without this guard a disconnect would be answered with a full
  // `kubectl get` on a timer - louder than what the user asked to stop.
  const pollEffect = app.slice(app.indexOf("const intervalSeconds = getAutoRefreshIntervalSeconds(settings);") - 400, app.indexOf("shouldPollResources(intervalSeconds, watchHealthy)"));
  assert.match(pollEffect, /connectedClusterIds\.includes\(activeCluster\.id\)/);

  // A watch is a long-lived kubectl process, so a disconnected cluster must not
  // have one opened for it. This was the hole that made disconnect look like it
  // had not worked: watches came straight back and kept talking to the cluster.
  assert.match(app, /const activeClusterConnected = Boolean\(activeCluster && connectedClusterIds\.includes\(activeCluster\.id\)\)/);
  assert.match(app, /enabled: isResourceTableView && activeClusterConnected/);

  // The table used to keep showing rows loaded before the disconnect, with
  // every action still on offer against a cluster the gateway now refuses.
  const router = fs.readFileSync(path.join(rendererRoot, "components/AppSectionRouter.tsx"), "utf8");
  assert.match(router, /\{activeCluster && props\.activeClusterConnected \? \(/);
  assert.match(router, /<DisconnectedClusterPanel/);
  // Saving settings replaces the whole config from the PUT response. An absent
  // connection list means "not reported", not "nothing connected" - conflating
  // them turned the entire rail grey while the backend kept talking.
  assert.match(app, /connectedClusterIds: current\?\.connectedClusterIds \?\? updated\.connectedClusterIds \?\? \[\]/);

  // Left click connects, right click offers the menu.
  assert.match(rail, /onContextMenu=\{\(event\) => \{/);
  assert.match(rail, /connected\.has\(cluster\.id\) \? "connected" : "disconnected"/);

  // The state is a badge rather than a ring on the button. A ring lost to
  // `.cluster-rail-item.is-active`, which sets its own box-shadow later in the
  // stylesheet, so the one cluster being looked at showed no state at all.
  assert.match(rail, /<span className="cluster-rail-state"/);
  const layout = fs.readFileSync(path.join(rendererRoot, "styles/layout.css"), "utf8");
  assert.doesNotMatch(layout, /\.cluster-rail-item\.is-connected \{\s*box-shadow/, "a ring here would be overridden by is-active");
  assert.match(layout, /\.cluster-rail-item\.is-connected \.cluster-rail-state/);
  assert.match(layout, /\.cluster-rail-item\.is-disconnected \{[^}]*grayscale/, "colour alone is too weak on a column of small buttons");
  // The menu is shared with the cluster name above the resource tree, so which
  // item applies is decided there, from what the rail says about the cluster.
  const menu = fs.readFileSync(path.join(rendererRoot, "components/ClusterMenu.tsx"), "utf8");
  assert.match(rail, /connected=\{connected\.has\(menu\.cluster\.id\)\}/);
  assert.match(menu, /\{ disabled: connected \}/, "Connect is unavailable for an already connected cluster");
  assert.match(menu, /\{ disabled: !connected \}/, "Disconnect is unavailable for a disconnected one");

  // A cluster can be active and disconnected at the same time; clicking it then
  // has to reconnect rather than being treated as already open.
  assert.match(app, /cluster\.id === activeCluster\?\.id && connectedClusterIds\.includes\(cluster\.id\)/);

  // Disconnect is never forced on the first attempt.
  const controller = fs.readFileSync(path.join(rendererRoot, "hooks/useClusterController.ts"), "utf8");
  assert.match(controller, /api\.disconnectCluster\(cluster\.id, force\)/);
  assert.match(controller, /setDisconnectTarget\(\{ cluster, sessions: result\.sessions \}\)/);

  // Table and drawer cleanup on disconnect are exercised in cluster-open-dom.contract.test.cjs.
});

test("a silent refresh steps aside for the walk already running", () => {
  const refresh = loadTypeScript("utils/refresh.ts");
  assert.equal(refresh.shouldSkipSilentRefresh(true, true), true);
  assert.equal(refresh.shouldSkipSilentRefresh(true, false), false);
  // A refresh somebody asked for still replaces whatever is running.
  assert.equal(refresh.shouldSkipSilentRefresh(false, true), false);
  assert.equal(refresh.shouldSkipSilentRefresh(false, false), false);

  // grep contract, and it stays one: both panels walk the whole cluster per
  // refresh - nine lists
  // for Overview, five for Problems - so a tick that aborted the running walk
  // meant a cluster slower than the interval never finished one.
  for (const file of ["components/OverviewPanel.tsx", "components/ProblemsPanel.tsx"]) {
    const source = fs.readFileSync(path.join(rendererRoot, file), "utf8");
    assert.match(source, /shouldSkipSilentRefresh\(silent, requestRef\.current !== null\)/, file);
  }
});

test("late Pod changes cannot replace a different namespace or its revision", async () => {
  const previousWindow = global.window;
  global.window = { setTimeout: () => 0, clearTimeout: () => {} };
  try {
    const { load, batches, state } = createResourceLoaderHarness();
    const result = (scope) => {
      const items = [{ uid: scope }];
      return [{ items, tableBase: { scope, revision: scope, items } }];
    };
    const first = load("cluster-a", "pods", "blue");
    batches[0].resolve(result("blue"));
    await first;
    const old = load("cluster-a", "pods", "blue", true);
    assert.equal(batches[1].options.tableBases[0].revision, "blue");
    const fresh = load("cluster-a", "pods", "green", true);
    assert.deepEqual(batches[2].options.tableBases, []);
    batches[2].resolve(result("green"));
    await fresh;
    batches[1].resolve(result("blue"));
    assert.equal(await old, false);
    assert.equal(state.rows.pods[0].uid, "green");
    const again = load("cluster-a", "pods", "green", true);
    assert.equal(batches[3].options.tableBases[0].revision, "green");
    batches[3].resolve(result("green"));
    await again;
  } finally {
    global.window = previousWindow;
  }
});
test("Pod API retries a mismatched delta once with a plain full request", async () => {
  const { ApiClient } = loadTypeScript("api.ts");
  const api = new ApiClient("", ""),
    paths = [];
  const scope = JSON.stringify(["cluster-a", "pods", "blue"]);
  const items = [{ uid: "a" }];
  api.request = async (path) => {
    paths.push(path);
    return paths.length === 1 ? { scope, revision: "2", kind: "TableRowsV1", baseRevision: "wrong", parts: [[0, 1]], rawCount: 1 } : { items, rawCount: 1 };
  };
  const result = await api.resources("cluster-a", "pods", "blue", undefined, { tableBase: { scope, revision: "1", items } });
  assert.equal(result.items, items);
  assert.match(paths[0], /since=1/);
  assert.doesNotMatch(paths[1], /tableRows|since/);
});

test("watch keeps the last change without an extra leading request just below the debounce", () => {
  const { createWatchRefreshCoalescer } = loadTypeScript("hooks/useResourceWatch.ts");
  for (const [gap, expected] of [
    [50, 20],
    [200, 20],
    [300, 20],
    [320, 19],
    [330, 19],
    [340, 20],
    [400, 51],
  ]) {
    const clock = createTestScheduler();
    const { scheduler } = clock;
    const calls = [];
    let revision = 0;
    const queue = createWatchRefreshCoalescer(() => calls.push({ at: scheduler.now(), revision }), scheduler.setTimeout, scheduler.clearTimeout, scheduler.now);
    for (let t = 0; t < 64000; t += 10) {
      if (t < 60000 && t % gap === 0) {
        revision++;
        queue.requestRefresh();
      }
      clock.advance(10);
    }
    assert.equal(calls.length, expected, "gap " + gap);
    assert.equal(calls.at(-1).revision, revision);
    assert.equal(clock.pending(), 0);
  }
});

test("a slow watch load keeps one trailing request including the last change", async () => {
  const saved = global.window;
  global.window = { setTimeout: () => 0, clearTimeout: () => {} };
  try {
    const { createWatchRefreshCoalescer } = loadTypeScript("hooks/useResourceWatch.ts");
    for (const fast of [false, true]) {
      const { load, batches, state } = createResourceLoaderHarness();
      const { scheduler: s, advance } = createTestScheduler();
      const calls = [];
      const args = [() => calls.push(load("cluster-a", "pods", ["all"], true)), s.setTimeout, s.clearTimeout, s.now];
      const q = fast ? require("../../../scripts/watch-candidate.cjs")(createWatchRefreshCoalescer, ...args) : createWatchRefreshCoalescer(...args);
      for (let t = 0; t < 3000; t += 10) {
        if (t % 400 === 0 && t <= 2000) q.requestRefresh();
        advance(10);
      }
      assert.equal(calls.length, 3);
      assert.equal(batches.length, 1);
      assert.equal(batches[0].signal.aborted, false);
      batches[0].resolve([{ items: [{ uid: "old" }] }]);
      await Promise.all(calls);
      assert.equal(batches.length, 2);
      batches[1].resolve([{ items: [{ uid: "latest" }] }]);
      await Promise.resolve();
      await Promise.resolve();
      assert.deepEqual(state.rows.pods, [{ uid: "latest" }]);
      q.stop();
    }
  } finally {
    global.window = saved;
  }
});

test("network failure clears the table but preserves the editor scope until the draft is safe", async () => {
  const previous = global.window;
  global.window = { setTimeout: () => 0, clearTimeout: () => undefined };
  try {
    const dirty = { current: true };
    const { load, batches, state } = createResourceLoaderHarness(dirty);
    const failed = load();
    batches[0].reject(Error("Unable to connect to the server: connection refused"));
    assert.equal(await failed, false);
    assert.deepEqual(state.rows, {});
    assert.equal(state.activeCluster.id, "cluster-a");
    assert.equal(state.unavailableCluster, null);
    assert.deepEqual(state.namespaces, ["default"]);
    assert.ok(state.loadFailure);
  } finally {
    global.window = previous;
  }
});

test("ApiClient preserves authenticated requests, errors and disconnect conflicts", async (t) => {
  const { ApiClient, ApiError } = loadTypeScript("api.ts");
  const api = new ApiClient("https://gateway", "fixture");
  const sessions = { watches: 1, terminals: 2, portForwards: 0, sshSessions: 0 };
  const detail = { code: "DENIED", message: "Denied", rawStderr: "", commandPreview: "" };
  const responses = [
    Response.json({ sessions }, { status: 409 }),
    new Response(JSON.stringify({ stopped: sessions })),
    Response.json({ detail }, { status: 403 }),
    new Response("plain"),
    Response.json({ ok: true }),
  ];
  const mock = t.mock.method(globalThis, "fetch", async () => responses.shift());
  assert.deepEqual(await api.disconnectCluster("a"), { ok: false, sessions });
  assert.deepEqual(await api.disconnectCluster("a", true), { ok: true, stopped: sessions });
  const [url, init] = mock.mock.calls[1].arguments;
  assert.equal(url, "https://gateway/clusters/a/disconnect?force=true");
  assert.equal(init.method, "POST");
  assert.equal(init.headers["X-KubeDeck-Token"], "fixture");
  await assert.rejects(api.health(), (error) => {
    assert.ok(error instanceof ApiError);
    assert.deepEqual(error.info, detail);
    return true;
  });
  const { signal } = new AbortController();
  assert.equal(await api.request("/text", { signal, headers: { Accept: "text/plain" } }), "plain");
  assert.equal(mock.mock.calls[3].arguments[1].signal, signal);
  assert.equal(mock.mock.calls[3].arguments[1].headers.Accept, "text/plain");
  assert.deepEqual(await api.health(), { ok: true });
});

test("ApiClient builds authenticated socket routes with encoded paths and options", () => {
  const { ApiClient } = loadTypeScript("api.ts");
  const api = new ApiClient("https://gateway", "a+b");
  assert.equal(api.resourceWatchEventsUrl("c", "a/b", ""), "wss://gateway/clusters/c/resources/a%2Fb/watch-events?namespace=all&token=a%2Bb");
  assert.equal(api.podLogsStreamUrl("c", "ns", "p", { tail: 12, previous: true }), "wss://gateway/clusters/c/pods/ns/p/logs/stream?tail=12&previous=true&token=a%2Bb");
  assert.equal(api.nodeSshUrl("c", "a b"), "wss://gateway/clusters/c/nodes/a%20b/ssh?token=a%2Bb");
  const local = new ApiClient("http://gateway", "t");
  assert.equal(local.podTerminalUrl("c", "ns", "p", "app", "sh", { cols: 80, rows: 24 }), "ws://gateway/clusters/c/pods/ns/p/terminal?token=t&container=app&shell=sh&cols=80&rows=24");
});
