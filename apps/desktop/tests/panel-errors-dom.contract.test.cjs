// Panels that poll, and the application's one error banner.
//
// A poll that succeeds used to clear the banner whatever was on it - a failed
// settings save, a failed load - within seconds; and the panels that show
// their own error also put it on the banner, so it appeared twice.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadComponent, mount, React, window } = require("./helpers/dom.cjs");

const { WatchDiagnostics } = loadComponent("components/WatchDiagnostics.tsx");
const { PortForwardsPanel } = loadComponent("components/PortForwardsPanel.tsx");

const settle = () => React.act(async () => new Promise((resolve) => window.setTimeout(resolve, 0)));
// The refresh button holds "pending" for a moment and ignores a second press
// meanwhile, so a test that presses it twice waits the action out.
const ASYNC_ACTION_SETTLE_MS = 1600;
const settleAction = () => React.act(async () => new Promise((resolve) => window.setTimeout(resolve, ASYNC_ACTION_SETTLE_MS)));
const t = (key) => key;
const CLUSTER = { id: "c1", displayName: "prod" };

test("a watch status poll clears only the error it raised itself", async (t_) => {
  const reports = [];
  let fail = false;
  const api = {
    watchStatus: async () => {
      if (fail) throw new Error("gateway went away");
      return { mode: "cache-invalidation", total: 0, active: 0, watches: [] };
    },
  };
  const view = mount(React.createElement(WatchDiagnostics, { api, activeCluster: CLUSTER, selectedNamespaces: ["default"], resourceTab: "pods", t, onError: (error) => reports.push(error) }));
  t_.after(() => view.unmount());
  await settle();
  assert.deepEqual(reports, [], "a successful poll with nothing of its own to clear leaves the banner alone");

  fail = true;
  view.click(view.all("button").find((button) => button.textContent.includes("common.refresh")));
  await settleAction();
  assert.equal(reports.length, 1);
  assert.match(reports[0].message, /gateway went away/);

  fail = false;
  view.click(view.all("button").find((button) => button.textContent.includes("common.refresh")));
  await settleAction();
  assert.equal(reports.at(-1), null, "its own error is taken down once it recovers");
});

test("a port-forward failure is shown in the panel, once, and copy says whether it copied", async (t_) => {
  let fail = true;
  const api = {
    portForwards: async () => {
      if (fail) throw new Error("port-forward list failed");
      return {
        items: [
          {
            id: "pf1",
            clusterId: "c1",
            namespace: "default",
            resource: "svc",
            name: "api",
            localPort: 8080,
            remotePort: 80,
            status: "running",
            pid: 42,
            url: "http://localhost:8080",
            source: "kubedeck",
            stoppable: true,
          },
        ],
      };
    },
  };
  const view = mount(React.createElement(PortForwardsPanel, { api, cluster: CLUSTER, copyLabel: "copy", t }));
  t_.after(() => view.unmount());
  await settle();
  assert.equal(view.all(".error-panel").length, 1, "the failure is on the panel");
  assert.match(view.text(".error-panel"), /port-forward list failed/);

  fail = false;
  view.click(view.all("button").find((button) => button.textContent.includes("common.refresh")));
  await settleAction();
  assert.equal(view.all(".error-panel").length, 0);

  // No clipboard in this window: the panel must not claim it copied.
  view.click(view.all("button").find((button) => button.textContent === "portForwards.copyUrl"));
  await settle();
  assert.match(view.text(".port-forward-message"), /portForwards\.copyFailed/);
});

test("opening Settings does not take down the error that brought the user there", async (t_) => {
  const { ResourceCacheDiagnostics } = loadComponent("components/ResourceCacheDiagnostics.tsx");
  const reports = [];
  const api = { resourceCacheStatus: async () => ({ items: [], ttlSeconds: 15 }) };
  const view = mount(React.createElement(ResourceCacheDiagnostics, { api, activeCluster: CLUSTER, t, onError: (error) => reports.push(error) }));
  t_.after(() => view.unmount());
  await settle();
  assert.deepEqual(reports, [], "a kubectl error with an Open settings button stays on the banner");
});

test("table report uses numbered clusters and only approved counters", () => {
  const { tableReport } = loadComponent("utils/tableDiagnostics.ts");
  const unsafe = "secret-widget https://private.test/token";
  const record = {
    resource: "services",
    clusterId: unsafe,
    namespace: unsafe,
    outputTail: [unsafe],
    commandPreview: unsafe,
    lastReason: unsafe,
    hits: 2,
    evictions: 1,
    full: 2,
    deltas: 12,
    lastRows: 1,
    recalculated: 18,
  };
  const all = [record, { ...record, clusterId: "other", resource: "deployments" }, { ...record, resource: "secrets" }, { ...record, resource: "custom.example.com" }];
  const report = tableReport({ tables: all, items: [unsafe] }, { watches: all.map((r) => ({ ...r, status: "running", subscribers: 1, snapshot: { ...r, bytes: 4210, ageSeconds: 4 } })) });
  assert.equal(report.gateway.length, 2);
  assert.equal(report.watches.length, 2);
  assert.equal(report.gateway[0].cluster, report.watches[0].cluster);
  assert.equal(report.watches[0].gatewayBase.bytes, 4210);
  assert.equal(report.gateway[0].lastRows, 1);
  assert.doesNotMatch(JSON.stringify(report), /secret|private|token|other|custom|commandPreview|outputTail/);
});

test("cache diagnostics filter counters by cluster and stop reading when closed", async (t_) => {
  const { ResourceCacheDiagnostics } = loadComponent("components/ResourceCacheDiagnostics.tsx");
  let reads = 0;
  const api = {
    resourceCacheStatus: async () => {
      reads++;
      return {
        items: [],
        tables: [
          { clusterId: "c1", resource: "deployments", full: 1, deltas: 9, lastRows: 1, recalculated: 31, hits: 0, evictions: 1, lastReason: "limit" },
          { clusterId: "c2", resource: "services" },
        ],
      };
    },
  };
  const view = mount(React.createElement(ResourceCacheDiagnostics, { api, activeCluster: CLUSTER, t, onError: assert.fail }));
  t_.after(() => view.unmount());
  await settle();
  const text = view.container.textContent;
  assert.match(text, /deployments/);
  assert.match(text, /1 \/ 31/);
  assert.match(text, /cache.reason.limit/);
  assert.doesNotMatch(text, /services/);
  assert.equal(reads, 1);
});

test("port forwards group identical targets by cluster and ignore superseded reads", async (ctx) => {
  const gates = [];
  const api = { portForwards: (signal) => new Promise((resolve, reject) => gates.push({ resolve, reject, signal })) };
  const clusters = [
    { id: "a", displayName: "Production" },
    { id: "b", displayName: "Development" },
  ];
  const render = (cluster) => React.createElement(PortForwardsPanel, { api, cluster, clusters, t, copyLabel: "copy" });
  const view = mount(render(clusters[0]));
  ctx.after(() => view.unmount());
  view.update(render(clusters[1]));
  view.update(render(clusters[0]));
  assert.equal(gates[0].signal.aborted, true);
  const session = (id, port) => ({
    id: id + "-" + port,
    clusterId: id,
    resource: "services",
    namespace: "default",
    name: "web",
    localPort: port,
    remotePort: 80,
    stoppable: true,
    status: "running",
    url: "http://localhost:" + port,
  });
  await React.act(async () => gates[2].resolve({ items: [session("a", 8011), session("b", 8012), session("a", 8013)] }));
  await React.act(async () => gates[0].resolve({ items: [] }));
  await React.act(async () => gates[1].reject(new Error("old failure")));
  assert.equal(view.all(".error-panel").length, 0);
  const groups = view.all(".port-forward-group");
  assert.equal(groups.length, 2);
  assert.match(groups[0].textContent, /Production \(a\).*8011.*8013/);
  assert.match(groups[1].textContent, /Development \(b\).*8012/);
});
test("a failed restart removes the stopped forward and retains the failure", async (ctx) => {
  let live = true,
    reads = 0;
  const api = {
    portForwards: async () => {
      reads++;
      return { items: live ? [{ id: "a", clusterId: CLUSTER.id, namespace: "default", resource: "svc", name: "api", stoppable: true, status: "running", url: "http://localhost:8080" }] : [] };
    },
    stopPortForward: async () => {
      live = false;
    },
    startPortForward: async () => {
      throw Error("busy");
    },
  };
  const v = mount(React.createElement(PortForwardsPanel, { api, cluster: CLUSTER, copyLabel: "copy", t }));
  ctx.after(() => v.unmount());
  await settle();
  v.click(v.all("button").find((b) => b.textContent === "portForwards.restart"));
  await settle();
  assert.equal(reads, 2);
  assert.equal(v.all(".port-forward-card").length, 0);
  assert.match(v.container.textContent, /busy/);
});
