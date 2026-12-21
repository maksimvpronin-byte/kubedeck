const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { buildSearchResourceSpecs, deduplicateSearchResults, parseApiResources, rankRawItems, scoreSearchResult } = require("../dist/main/backend/search/searchEngine.js");
const { buildSearchResponse, handleSearchRequest, matchSearchRoute } = require("../dist/main/backend/routes/search.js");
const { ClusterNotFoundError } = require("../dist/main/backend/config/configStore.js");
const { KubectlError } = require("../dist/main/backend/kubectl/errors.js");
const { clearApiResourcesCache, getApiResourcesOutput } = require("../dist/main/backend/resources/apiResourcesCache.js");

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

function fakeConfigStore() {
  return {
    load() {
      return {
        settings: { kubectlPath: "kubectl" },
        clusters: [{ id: "cluster-1", kubeconfigPath: "C:\\temp\\cluster-1.yaml" }],
      };
    },
    getCluster(clusterId, config = this.load()) {
      const cluster = config.clusters.find((item) => item.id === clusterId);
      if (!cluster) throw new ClusterNotFoundError(clusterId);
      return cluster;
    },
  };
}

function apiResourcesOutput() {
  return [
    "NAME SHORTNAMES APIVERSION NAMESPACED KIND VERBS",
    "pods po v1 true Pod [get list watch]",
    "deployments deploy apps/v1 true Deployment [get list watch]",
    "widgets wd widgets.example.com/v1 true Widget [get list watch]",
    "clusterwidgets cw widgets.example.com/v1 false ClusterWidget [get list watch]",
  ].join("\n");
}

function rawForResource(resource) {
  const baseMetadata = {
    uid: `${resource}-uid`,
    name: resource === "pods" ? "api-server" : `${resource}-item`,
    namespace: "default",
    creationTimestamp: "2026-06-22T10:00:00Z",
    labels: { app: "api", team: "platform" },
    annotations: { owner: "sre" },
  };
  if (resource === "pods") {
    return {
      items: [
        {
          apiVersion: "v1",
          kind: "Pod",
          metadata: baseMetadata,
          spec: { nodeName: "worker-1", containers: [{ name: "api" }] },
          status: { phase: "Running", podIP: "10.0.0.10" },
        },
      ],
    };
  }
  if (resource === "deployments") {
    return {
      items: [
        {
          apiVersion: "apps/v1",
          kind: "Deployment",
          metadata: baseMetadata,
          spec: { replicas: 2 },
          status: { readyReplicas: 2, availableReplicas: 2 },
        },
      ],
    };
  }
  if (resource === "customresourcedefinitions") {
    return {
      items: [
        {
          apiVersion: "apiextensions.k8s.io/v1",
          kind: "CustomResourceDefinition",
          metadata: {
            uid: "crd-widget",
            name: "widgets.widgets.example.com",
            creationTimestamp: "2026-06-22T08:00:00Z",
          },
          spec: {
            group: "widgets.example.com",
            scope: "Namespaced",
            names: { plural: "widgets", kind: "Widget" },
          },
        },
      ],
    };
  }
  if (resource === "widgets.widgets.example.com") {
    return {
      items: [
        {
          apiVersion: "widgets.example.com/v1",
          kind: "Widget",
          metadata: {
            uid: "widget-1",
            name: "widget-blue",
            namespace: "default",
            labels: { app: "widget" },
          },
          spec: { type: "blue" },
          status: { phase: "Ready" },
        },
      ],
    };
  }
  return { items: [] };
}

test("search scoring prefers exact names and requires every token", () => {
  const raw = {
    kind: "Pod",
    metadata: {
      name: "api-server",
      namespace: "default",
      labels: { app: "api", team: "platform" },
    },
    status: { phase: "Running" },
  };
  const exact = scoreSearchResult("api-server", "pods", raw, {
    name: "api-server",
    namespace: "default",
    kind: "Pod",
  });
  const label = scoreSearchResult("api platform", "pods", raw, {
    name: "api-server",
    namespace: "default",
    kind: "Pod",
  });
  const missing = scoreSearchResult("api missing", "pods", raw, {
    name: "api-server",
    namespace: "default",
    kind: "Pod",
  });
  assert.ok(exact.score > label.score);
  assert.ok(exact.matchedFields.includes("name"));
  assert.ok(label.matchedFields.includes("labels"));
  assert.equal(missing.score, 0);
});

test("api discovery adds matching CRD definitions and instances", () => {
  const definitions = parseApiResources(apiResourcesOutput());
  assert.equal(definitions.find((item) => item.kind === "Deployment").apiGroup, "apps");
  assert.equal(definitions.find((item) => item.kind === "Pod").apiGroup, "");
  const specs = buildSearchResourceSpecs("widget", true, definitions);
  assert.ok(specs.some((item) => item.resource === "customresourcedefinitions"));
  assert.ok(specs.some((item) => item.resource === "widgets.widgets.example.com"));
  assert.ok(specs.some((item) => item.resource === "clusterwidgets.widgets.example.com"));
  const disabled = buildSearchResourceSpecs("widget", false, definitions);
  assert.equal(
    disabled.some((item) => item.crdInstance),
    false,
  );
});

test("ranking and deduplication keep the highest scoring resource row", () => {
  const spec = {
    resource: "pods",
    kind: "Pod",
    scope: "namespaced",
    normalizer: "resource",
  };
  const ranked = rankRawItems(spec, rawForResource("pods").items, "api", 10);
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].name, "api-server");
  assert.equal(ranked[0].namespace, "default");
  assert.equal(ranked[0].source, "global-search");
  const lower = { ...ranked[0], score: 1 };
  const deduplicated = deduplicateSearchResults([lower, ranked[0]]);
  assert.equal(deduplicated.length, 1);
  assert.equal(deduplicated[0].score, ranked[0].score);
});

test("Global Search runs sources concurrently and preserves partial errors", async (t) => {
  const commands = [];
  let active = 0;
  let maximumActive = 0;
  const runner = {
    async run(command) {
      commands.push(command.args);
      return {
        ok: true,
        stdout: apiResourcesOutput(),
        stderr: "",
        commandPreview: "kubectl api-resources",
        returnCode: 0,
      };
    },
    async runJson(command) {
      commands.push(command.args);
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      const resource = command.args[1];
      if (resource === "services") {
        throw new KubectlError({
          code: "FORBIDDEN",
          message: "kubectl command failed",
          rawStderr: "forbidden",
          commandPreview: "kubectl get services -A -o json",
        });
      }
      return rawForResource(resource);
    },
  };
  const body = await buildSearchResponse(
    fakeConfigStore(),
    runner,
    "cluster-1",
    {
      query: "api",
      namespaces: ["all"],
      limit: 50,
      includeCrdInstances: true,
    },
    () => {},
    () => new Date("2026-06-22T12:00:00Z"),
  );
  assert.ok(maximumActive > 1);
  assert.equal(body.summary.query, "api");
  assert.equal(body.summary.generatedAt, "2026-06-22T12:00:00.000Z");
  assert.equal(body.errors.length, 1);
  assert.equal(body.errors[0].resource, "services");
  assert.ok(body.items.some((item) => item.name === "api-server"));
  assert.ok(commands.some((args) => args.includes("-A")));

  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const handled = handleSearchRequest(request, response, pathname, fakeConfigStore(), runner, () => {});
    if (!handled) {
      response.statusCode = 404;
      response.end();
    }
  });
  const baseUrl = await listen(server);
  t.after(() => close(server));
  const response = await fetch(`${baseUrl}/clusters/cluster-1/search?q=api&namespace=all&limit=20&includeCrdInstances=false`);
  assert.equal(response.status, 200);
  const responseBody = await response.json();
  assert.equal(responseBody.summary.query, "api");
  assert.ok(Array.isArray(responseBody.items));
});

test("Global Search supports namespace lists and cluster-only mode", async () => {
  const commands = [];
  const runner = {
    async run() {
      return {
        ok: true,
        stdout: apiResourcesOutput(),
        stderr: "",
        commandPreview: "kubectl api-resources",
        returnCode: 0,
      };
    },
    async runJson(command) {
      commands.push(command.args);
      return { items: [] };
    },
  };
  await buildSearchResponse(fakeConfigStore(), runner, "cluster-1", {
    query: "worker",
    namespaces: ["team-a", "team-b"],
    limit: 10,
    includeCrdInstances: false,
  });
  assert.ok(commands.some((args) => args.includes("team-a")));
  assert.ok(commands.some((args) => args.includes("team-b")));
  assert.ok(commands.some((args) => args[1] === "nodes" && !args.includes("-n")));
});

test("Global Search excludes namespaces before ranking and keeps cluster resources", async (t) => {
  const commands = [];
  const runner = {
    async runJson(command) {
      commands.push(command.args);
      if (command.args[1] === "nodes") {
        return { items: [{ kind: "Node", metadata: { name: "api-node" } }] };
      }
      if (command.args[1] !== "pods") return { items: [] };
      const {
        items: [pod],
      } = rawForResource("pods");
      return {
        items: [
          ...Array.from({ length: 12 }, (_, index) => ({ ...pod, metadata: { name: "api", uid: "hidden-" + index, namespace: "tools" } })),
          { ...pod, metadata: { name: "visible-api", namespace: "new" } },
        ],
      };
    },
  };
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    handleSearchRequest(request, response, pathname, fakeConfigStore(), runner, () => {});
  });
  const baseUrl = await listen(server);
  t.after(() => close(server));
  const searchUrl = baseUrl + "/clusters/cluster-1/search?q=api&limit=10&includeCrdInstances=false";
  const response = await fetch(searchUrl + "&namespace=%21tools,%21kube-system");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(
    body.items.filter((item) => item.resource === "pods").map((item) => item.namespace),
    ["new"],
  );
  assert.ok(body.items.some((item) => item.resource === "nodes"));
  assert.equal(commands.filter((args) => args[1] === "pods").length, 1);
  assert.ok(commands.some((args) => args[1] === "pods" && args.includes("-A")));
  const mixed = await fetch(searchUrl + "&namespace=%21tools,default");
  assert.equal(mixed.status, 400);
  assert.equal((await mixed.json()).detail.code, "INVALID_NAMESPACE_SCOPE");
});

test("Global Search validates query, limit, route, and missing cluster", async (t) => {
  assert.equal(matchSearchRoute("POST", "/clusters/cluster-1/search"), null);
  assert.equal(matchSearchRoute("GET", "/clusters/cluster-1/search").clusterId, "cluster-1");
  let calls = 0;
  const runner = {
    async run() {
      calls += 1;
      return { stdout: apiResourcesOutput() };
    },
    async runJson() {
      calls += 1;
      return { items: [] };
    },
  };
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    handleSearchRequest(request, response, pathname, fakeConfigStore(), runner, () => {});
  });
  const baseUrl = await listen(server);
  t.after(() => close(server));

  const tooShort = await fetch(`${baseUrl}/clusters/cluster-1/search?q=a`);
  assert.equal(tooShort.status, 400);
  assert.equal((await tooShort.json()).detail.code, "SEARCH_QUERY_TOO_SHORT");

  const badLimit = await fetch(`${baseUrl}/clusters/cluster-1/search?q=api&limit=501`);
  assert.equal(badLimit.status, 400);
  assert.equal((await badLimit.json()).detail.code, "INVALID_SEARCH_LIMIT");

  const missing = await fetch(`${baseUrl}/clusters/missing/search?q=api`);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).detail.code, "CLUSTER_NOT_FOUND");
  assert.equal(calls, 0);
});

test("Global Search returns a partial response on total timeout", async () => {
  let aborted = false;
  const runner = {
    async run() {
      return {
        ok: true,
        stdout: "NAME SHORTNAMES APIVERSION NAMESPACED KIND VERBS\n",
        stderr: "",
        commandPreview: "kubectl api-resources",
        returnCode: 0,
      };
    },
    async runJson(_command, signal) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 50);
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            clearTimeout(timer);
            reject(new Error("cancelled"));
          },
          { once: true },
        );
      });
      return { items: [] };
    },
  };
  const body = await buildSearchResponse(
    fakeConfigStore(),
    runner,
    "cluster-1",
    {
      query: "api",
      namespaces: ["all"],
      limit: 10,
      includeCrdInstances: false,
    },
    () => {},
    () => new Date("2026-06-22T12:00:00Z"),
    { totalTimeoutSeconds: 0.01, concurrency: 1 },
  );
  assert.ok(body.errors.some((error) => error.code === "SEARCH_TIMEOUT"));
  assert.equal(body.summary.errors, 1);
  assert.equal(aborted, true);
});

test("Global Search reuses the shared api-resources discovery cache across calls", async () => {
  const clusterId = "cluster-cache-reuse";
  clearApiResourcesCache(clusterId);
  const configStore = {
    load() {
      return {
        settings: { kubectlPath: "kubectl" },
        clusters: [{ id: clusterId, kubeconfigPath: "C:\\temp\\cluster-cache.yaml" }],
      };
    },
    getCluster(id, config = this.load()) {
      const cluster = config.clusters.find((item) => item.id === id);
      if (!cluster) throw new ClusterNotFoundError(id);
      return cluster;
    },
  };
  let discoveryCalls = 0;
  const runner = {
    async run() {
      discoveryCalls += 1;
      return { ok: true, stdout: apiResourcesOutput(), stderr: "", commandPreview: "kubectl api-resources", returnCode: 0 };
    },
    async runJson() {
      return { items: [] };
    },
  };
  const options = { query: "api", namespaces: ["all"], limit: 10, includeCrdInstances: false };

  await buildSearchResponse(configStore, runner, clusterId, options);
  assert.equal(discoveryCalls, 1);

  await buildSearchResponse(configStore, runner, clusterId, options);
  assert.equal(discoveryCalls, 1, "second search within the TTL must reuse the cached discovery output");

  clearApiResourcesCache(clusterId);
  await buildSearchResponse(configStore, runner, clusterId, options);
  assert.equal(discoveryCalls, 2, "clearing the shared cache (as cluster removal/edit does) must force a fresh discovery call");
});

test("an item the query cannot match is never normalized", () => {
  const spec = { resource: "pods", kind: "Pod", scope: "namespaced", normalizer: "resource" };
  let containerReads = 0;
  const item = {
    kind: "Pod",
    metadata: { uid: "u1", name: "api-server", namespace: "default", labels: { app: "api" }, annotations: {} },
    status: { phase: "Running", containerStatuses: [{ name: "api", ready: true, restartCount: 0, state: { running: {} } }] },
    spec: {
      // Only `podSummary` walks the containers; the text a query is matched
      // against is built from metadata, status and four spec keys.
      get containers() {
        containerReads += 1;
        return [{ name: "api", image: "example/api:1", resources: {} }];
      },
    },
  };

  assert.deepEqual(rankRawItems(spec, [item], "no-such-thing", 10), []);
  assert.equal(containerReads, 0, "a pod that cannot match must not be summarized");

  const matched = rankRawItems(spec, [item], "api-server", 10);
  assert.equal(matched.length, 1);
  assert.ok(containerReads > 0, "a pod that matches is summarized as before");
  assert.equal(matched[0].name, "api-server");
});

test("a custom resource definition is still found by the kind it defines", () => {
  // The rule-out pass runs before normalization, so it has to know that a CRD
  // reports "IngressRoute" rather than its own kind of
  // "CustomResourceDefinition" - otherwise this search would find nothing.
  const spec = { resource: "customresourcedefinitions", kind: "CustomResourceDefinition", scope: "cluster", normalizer: "resource" };
  const item = {
    apiVersion: "apiextensions.k8s.io/v1",
    kind: "CustomResourceDefinition",
    metadata: { uid: "crd-1", name: "ingressroutes.traefik.io", labels: {}, annotations: {} },
    spec: { group: "traefik.io", scope: "Namespaced", names: { kind: "IngressRoute", plural: "ingressroutes", singular: "ingressroute" }, versions: [{ name: "v1alpha1", served: true }] },
    status: {},
  };

  const ranked = rankRawItems(spec, [item], "IngressRoute", 10);
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].kind, "IngressRoute");
  assert.ok(ranked[0].matchedFields.includes("kind"));

  // A kind that is only a candidate, never the real one, still does not match.
  assert.deepEqual(rankRawItems(spec, [item], "EgressRoute", 10), []);
});

test("scoring lowercases each field once and keeps the order of matchedFields", () => {
  const raw = {
    kind: "Pod",
    metadata: {
      name: "API-Server",
      namespace: "Default",
      labels: { app: "API" },
      annotations: { owner: "API team" },
    },
    status: { phase: "Running", message: "api is running" },
  };
  const summary = { name: "API-Server", namespace: "Default", kind: "Pod" };

  const scored = scoreSearchResult("api", "pods", raw, summary);
  // name first, then the remaining fields in the order the haystack is built.
  assert.deepEqual(scored.matchedFields, ["name", "labels", "annotations", "status"]);
  assert.equal(scored.score, 510);

  // Case is irrelevant to matching, on both sides of the comparison.
  assert.equal(scoreSearchResult("API", "pods", raw, summary).score, scored.score);
  assert.equal(scoreSearchResult("api-server", "pods", raw, summary).score, 1010);
});

function singleClusterStore(clusterId) {
  return {
    load() {
      return { settings: { kubectlPath: "kubectl" }, clusters: [{ id: clusterId, kubeconfigPath: `C:\temp\${clusterId}.yaml` }] };
    },
    getCluster(id, config = this.load()) {
      const cluster = config.clusters.find((item) => item.id === id);
      if (!cluster) throw new ClusterNotFoundError(id);
      return cluster;
    },
  };
}

function slowDiscoveryRunner() {
  const discoveries = [];
  return {
    discoveries,
    run() {
      return new Promise((resolve) => discoveries.push(() => resolve({ ok: true, stdout: apiResourcesOutput(), stderr: "", commandPreview: "kubectl api-resources", returnCode: 0 })));
    },
    async runJson() {
      return { items: [] };
    },
  };
}

test("searches typed against a cold cache share one discovery", async () => {
  const clusterId = "cluster-shared-discovery";
  clearApiResourcesCache(clusterId);
  const runner = slowDiscoveryRunner();
  const options = { query: "api", namespaces: ["all"], limit: 10, includeCrdInstances: true };
  // Three keystrokes, 300ms apart in real life: each one used to start its own
  // `kubectl api-resources`.
  const searches = [1, 2, 3].map(() => buildSearchResponse(singleClusterStore(clusterId), runner, clusterId, options));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runner.discoveries.length, 1);
  runner.discoveries[0]();
  const bodies = await Promise.all(searches);
  assert.ok(bodies.every((body) => body.errors.length === 0));
  clearApiResourcesCache(clusterId);
});

test("slow discovery counts against the search budget, and the search still answers", async () => {
  const clusterId = "cluster-slow-discovery";
  clearApiResourcesCache(clusterId);
  const runner = slowDiscoveryRunner();
  const started = Date.now();
  const body = await buildSearchResponse(
    singleClusterStore(clusterId),
    runner,
    clusterId,
    { query: "api", namespaces: ["all"], limit: 10, includeCrdInstances: true },
    () => {},
    () => new Date(),
    {
      totalTimeoutSeconds: 0.2,
    },
  );
  assert.ok(Date.now() - started < 1000, "the whole search stays near its budget");
  assert.ok(
    body.errors.some((error) => error.code === "SEARCH_DISCOVERY_TIMEOUT"),
    "and says custom resources were left out",
  );
  assert.ok(body.summary.sources.pods !== undefined || body.errors.some((error) => error.code === "SEARCH_TIMEOUT"), "built-in kinds were still searched");

  // The discovery it gave up on keeps running and fills the cache for the next search.
  runner.discoveries[0]();
  await new Promise((resolve) => setImmediate(resolve));
  const next = await buildSearchResponse(singleClusterStore(clusterId), runner, clusterId, { query: "api", namespaces: ["all"], limit: 10, includeCrdInstances: true });
  assert.equal(runner.discoveries.length, 1);
  assert.ok(!next.errors.some((error) => error.code === "SEARCH_DISCOVERY_TIMEOUT"));
  clearApiResourcesCache(clusterId);
});

test("a search cancelled while discovery runs stops waiting at once", async () => {
  const clusterId = "cluster-cancel-discovery";
  clearApiResourcesCache(clusterId);
  const runner = slowDiscoveryRunner();
  const controller = new AbortController();
  const search = buildSearchResponse(
    singleClusterStore(clusterId),
    runner,
    clusterId,
    { query: "api", namespaces: ["all"], limit: 10, includeCrdInstances: true },
    () => {},
    () => new Date(),
    {},
    controller.signal,
  );
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  const body = await search;
  assert.deepEqual(body.items, []);
  runner.discoveries[0]();
  clearApiResourcesCache(clusterId);
});

test("already cancelled discovery starts no process, including with a warm cache", async () => {
  const clusterId = "cancel-before-discovery";
  clearApiResourcesCache(clusterId);
  const runner = slowDiscoveryRunner();
  const store = singleClusterStore(clusterId);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(getApiResourcesOutput(store, runner, clusterId, Date.now, { signal: controller.signal }), { name: "AbortError" });
  assert.equal(runner.discoveries.length, 0);
  const warmup = getApiResourcesOutput(store, runner, clusterId);
  runner.discoveries[0]();
  await warmup;
  await assert.rejects(getApiResourcesOutput(store, runner, clusterId, Date.now, { signal: controller.signal }), { name: "AbortError" });
  assert.equal(runner.discoveries.length, 1);
  clearApiResourcesCache(clusterId);
});

test("failed discovery preserves built-in matches and declares the search incomplete", async () => {
  const clusterId = "failed-discovery";
  clearApiResourcesCache(clusterId);
  const body = await buildSearchResponse(
    singleClusterStore(clusterId),
    {
      async run() {
        throw new Error("discovery failed");
      },
      async runJson(command) {
        return rawForResource(command.args[1]);
      },
    },
    clusterId,
    { query: "api", namespaces: ["all"], limit: 120, includeCrdInstances: true },
  );
  assert.ok(body.items.some((item) => item.resource === "pods"));
  assert.ok(body.errors.some((error) => error.code === "SEARCH_DISCOVERY_FAILED"));
  assert.ok(body.summary.errors > 0);
  clearApiResourcesCache(clusterId);
});

test("cancelling one discovery waiter preserves the shared result for another", async () => {
  const clusterId = "independent-discovery-waiters";
  clearApiResourcesCache(clusterId);
  const runner = slowDiscoveryRunner();
  const store = singleClusterStore(clusterId);
  const controller = new AbortController();
  const cancelled = getApiResourcesOutput(store, runner, clusterId, Date.now, { signal: controller.signal });
  const surviving = getApiResourcesOutput(store, runner, clusterId);
  const rejection = assert.rejects(cancelled, { name: "AbortError" });
  controller.abort();
  await rejection;
  runner.discoveries[0]();
  assert.equal((await surviving).stdout, apiResourcesOutput());
  assert.equal((await getApiResourcesOutput(store, runner, clusterId)).cached, true);
  assert.equal(runner.discoveries.length, 1);
  clearApiResourcesCache(clusterId);
});

test("search visits every selected namespace and reports overflow from a single kind", async (t) => {
  const visited = [];
  const runner = {
    run: async () => ({ stdout: apiResourcesOutput() }),
    runJson: async ({ args }) => {
      if (args[1] !== "pods") return { items: [] };
      const namespace = args[args.indexOf("-n") + 1];
      visited.push(namespace);
      return { items: namespace === "ns21" ? Array.from({ length: 5 }, (_, i) => ({ kind: "Pod", metadata: { uid: "pod-" + i, name: "web-" + i, namespace } })) : [] };
    },
  };
  const server = http.createServer((request, response) => handleSearchRequest(request, response, "/clusters/cluster-1/search", fakeConfigStore(), runner, () => {}));
  const base = await listen(server);
  t.after(() => close(server));
  const namespaces = Array.from({ length: 21 }, (_, i) => "ns" + (i + 1));
  for (const limit of [3, 5, 6]) {
    visited.length = 0;
    const response = await fetch(base + "/clusters/cluster-1/search?q=web&includeCrdInstances=false&namespace=" + [...namespaces, "ns21"].join(",") + "&limit=" + limit);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(visited, namespaces);
    assert.equal(body.items.length, Math.min(5, limit));
    assert.equal(body.summary.limited, limit < 5);
    assert.equal(body.summary.errors, 0);
  }
});
