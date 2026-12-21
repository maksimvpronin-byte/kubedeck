const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { ConfigStore, KubeconfigEditError, MAX_KUBECONFIG_BYTES } = require("../dist/main/backend/config/configStore.js");
const { AuditStore } = require("../dist/main/backend/audit/auditStore.js");
const { handleClusterKubeconfigRequest, matchClusterKubeconfigRoute, validateKubeconfigDocument } = require("../dist/main/backend/routes/clusterKubeconfig.js");

const VALID_KUBECONFIG = [
  "apiVersion: v1",
  "kind: Config",
  "clusters:",
  "  - name: demo",
  "    cluster:",
  "      server: https://127.0.0.1:6443",
  "contexts:",
  "  - name: demo",
  "    context:",
  "      cluster: demo",
  "      user: demo",
  "current-context: demo",
  "users:",
  "  - name: demo",
  "    user:",
  "      token: super-secret-token",
  "",
].join("\n");

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

function createHarness(t, cleanup) {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-kubeconfig-"));
  const source = path.join(appDataRoot, "source.yaml");
  fs.writeFileSync(source, VALID_KUBECONFIG, "utf8");

  const configStore = new ConfigStore(appDataRoot);
  const auditStore = new AuditStore(appDataRoot, () => undefined);
  const cluster = configStore.importCluster(source, "demo cluster");
  const released = [];

  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const handled = handleClusterKubeconfigRequest(
      request,
      response,
      pathname,
      configStore,
      auditStore,
      async (clusterId) => {
        released.push(clusterId);
        await cleanup?.();
      },
      () => undefined,
    );
    if (!handled) {
      response.statusCode = 404;
      response.end("{}");
    }
  });

  t.after(() => {
    server.close();
    fs.rmSync(appDataRoot, { recursive: true, force: true });
  });

  return { appDataRoot, configStore, auditStore, cluster, released, server };
}

function auditLines(appDataRoot) {
  const auditPath = path.join(appDataRoot, "logs", "audit.jsonl");
  if (!fs.existsSync(auditPath)) return [];
  return fs
    .readFileSync(auditPath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function put(baseUrl, clusterId, body) {
  const response = await fetch(`${baseUrl}/clusters/${clusterId}/kubeconfig`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ revision: require("node:crypto").createHash("sha256").update(VALID_KUBECONFIG).digest("hex"), ...body }),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

test("an imported kubeconfig keeps pointing at the files beside its source", (t) => {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kubedeck-kubeconfig-"));
  t.after(() => fs.rmSync(appDataRoot, { recursive: true, force: true }));
  const sourceDir = path.join(appDataRoot, "from");
  fs.mkdirSync(sourceDir);
  const source = path.join(sourceDir, "config");
  const text = [
    "# kept as written",
    "apiVersion: v1",
    "kind: Config",
    "clusters:",
    "  - name: demo",
    "    cluster:",
    "      server: https://127.0.0.1:6443",
    "      certificate-authority: ca.crt",
    "users:",
    "  - name: demo",
    "    user:",
    "      client-key: keys/client.key",
    "      client-certificate: /etc/absolute.crt",
    "      exec:",
    "        command: ./bin/auth-helper",
    "  - name: path-lookup",
    "    user:",
    "      exec:",
    "        command: aws",
    "",
  ].join("\n");
  fs.writeFileSync(source, text, "utf8");

  const configStore = new ConfigStore(appDataRoot);
  const cluster = configStore.importCluster(source, "demo");
  const imported = fs.readFileSync(cluster.kubeconfigPath, "utf8");
  assert.match(imported, /# kept as written/);
  assert.ok(imported.includes(`certificate-authority: ${path.join(sourceDir, "ca.crt")}`));
  assert.ok(imported.includes(`client-key: ${path.join(sourceDir, "keys", "client.key")}`));
  assert.ok(imported.includes(`command: ${path.join(sourceDir, "bin", "auth-helper")}`));
  assert.match(imported, /client-certificate: \/etc\/absolute\.crt/);
  assert.match(imported, /command: aws/);

  // Nothing relative: the file is copied byte for byte.
  const plain = path.join(sourceDir, "plain");
  fs.writeFileSync(plain, VALID_KUBECONFIG, "utf8");
  assert.equal(fs.readFileSync(configStore.importCluster(plain, "plain").kubeconfigPath, "utf8"), VALID_KUBECONFIG);
});

test("kubeconfig route matching and document validation", () => {
  assert.deepEqual(matchClusterKubeconfigRoute("GET", "/clusters/demo/kubeconfig"), { clusterId: "demo", operation: "read" });
  assert.deepEqual(matchClusterKubeconfigRoute("PUT", "/clusters/demo/kubeconfig"), { clusterId: "demo", operation: "write" });
  assert.equal(matchClusterKubeconfigRoute("DELETE", "/clusters/demo/kubeconfig"), null);
  assert.equal(matchClusterKubeconfigRoute("GET", "/clusters/demo/namespaces"), null);

  assert.deepEqual(validateKubeconfigDocument(VALID_KUBECONFIG), { clusters: 1, contexts: 1 });

  for (const invalid of ["", "   ", "apiVersion: v1\nkind: Secret\nclusters: []\n", "clusters:\n  - name: demo\n", "kind: Config\ncontexts:\n  - name: demo\n", ":\n  - broken"]) {
    assert.throws(() => validateKubeconfigDocument(invalid), KubeconfigEditError, `expected rejection for ${JSON.stringify(invalid)}`);
  }
});

test("cluster kubeconfig is readable and writable through the gateway", async (t) => {
  const harness = createHarness(t);
  const baseUrl = await listen(harness.server);

  const read = await fetch(`${baseUrl}/clusters/${harness.cluster.id}/kubeconfig`);
  assert.equal(read.status, 200);
  const payload = await read.json();
  assert.equal(payload.content, VALID_KUBECONFIG);
  assert.equal(payload.editable, true);
  assert.equal(payload.maxBytes, MAX_KUBECONFIG_BYTES);

  const updated = VALID_KUBECONFIG.replace("https://127.0.0.1:6443", "https://10.0.0.1:6443");
  const saved = await put(baseUrl, harness.cluster.id, { content: updated, confirmation: { typedName: "demo cluster" } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.ok, true);

  assert.equal(fs.readFileSync(harness.cluster.kubeconfigPath, "utf8"), updated);
  // The previous content stays recoverable next to the file.
  assert.equal(fs.readFileSync(`${harness.cluster.kubeconfigPath}.bak`, "utf8"), VALID_KUBECONFIG);
  // Sessions and caches of the cluster are released because the endpoint may have moved.
  assert.deepEqual(harness.released, [harness.cluster.id]);
});

test("confirmed kubeconfig updates may save the display name and label together", async (t) => {
  const harness = createHarness(t);
  const baseUrl = await listen(harness.server);
  const content = VALID_KUBECONFIG.replace("6443", "6444");
  const rejected = await put(baseUrl, harness.cluster.id, { content, confirmation: { typedName: "new name" }, identity: { displayName: "new name", railLabel: "lo" } });
  assert.equal(rejected.status, 422);
  const response = await put(baseUrl, harness.cluster.id, { content, confirmation: { typedName: "demo cluster" }, identity: { displayName: "new name", railLabel: "lo" } });
  assert.equal(response.status, 200);
  assert.equal(response.body.cluster.displayName, "new name");
  assert.equal(response.body.cluster.railLabel, "LO");
  assert.equal(fs.readFileSync(harness.cluster.kubeconfigPath, "utf8"), content);
});

test("kubeconfig writes are rejected without confirmation, when invalid and when too large", async (t) => {
  const harness = createHarness(t);
  const baseUrl = await listen(harness.server);

  const unconfirmed = await put(baseUrl, harness.cluster.id, { content: VALID_KUBECONFIG, confirmation: { typedName: "wrong name" } });
  assert.equal(unconfirmed.status, 422);
  assert.equal(unconfirmed.body.detail.code, "CONFIRMATION_REQUIRED");

  const invalid = await put(baseUrl, harness.cluster.id, { content: "clusters: []\n", confirmation: { typedName: "demo cluster" } });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.detail.code, "INVALID_KUBECONFIG");

  const oversized = await put(baseUrl, harness.cluster.id, {
    content: `${VALID_KUBECONFIG}# ${"x".repeat(MAX_KUBECONFIG_BYTES)}\n`,
    confirmation: { typedName: "demo cluster" },
  });
  assert.equal(oversized.status, 413);

  const missing = await fetch(`${baseUrl}/clusters/not-a-cluster/kubeconfig`);
  assert.equal(missing.status, 404);

  // No rejected write may touch the file or release the cluster runtime.
  assert.equal(fs.readFileSync(harness.cluster.kubeconfigPath, "utf8"), VALID_KUBECONFIG);
  assert.deepEqual(harness.released, []);
});

test("kubeconfig audit records metadata only, never credentials", async (t) => {
  const harness = createHarness(t);
  const baseUrl = await listen(harness.server);

  await fetch(`${baseUrl}/clusters/${harness.cluster.id}/kubeconfig`);
  await put(baseUrl, harness.cluster.id, { content: VALID_KUBECONFIG, confirmation: { typedName: "demo cluster" } });

  const entries = auditLines(harness.appDataRoot);
  const actions = entries.map((entry) => entry.action);
  assert.ok(actions.includes("cluster.kubeconfig.read"));
  assert.ok(actions.includes("cluster.kubeconfig.update"));

  const serialized = JSON.stringify(entries);
  assert.doesNotMatch(serialized, /super-secret-token/);
  assert.doesNotMatch(serialized, /BEGIN [A-Z ]*PRIVATE KEY/);
  assert.doesNotMatch(serialized, /server: https/);
});

test("a kubeconfig outside the KubeDeck directory stays read-only", async (t) => {
  const harness = createHarness(t);
  const external = path.join(harness.appDataRoot, "external.yaml");
  fs.writeFileSync(external, VALID_KUBECONFIG, "utf8");

  const config = harness.configStore.load();
  config.clusters[0].kubeconfigPath = external;
  harness.configStore.save(config);

  const baseUrl = await listen(harness.server);
  const read = await fetch(`${baseUrl}/clusters/${harness.cluster.id}/kubeconfig`);
  assert.equal(read.status, 200);
  assert.equal((await read.json()).editable, false);

  const rejected = await put(baseUrl, harness.cluster.id, { content: VALID_KUBECONFIG, confirmation: { typedName: "demo cluster" } });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.detail.code, "KUBECONFIG_NOT_EDITABLE");
  assert.equal(fs.existsSync(`${external}.bak`), false);
});

test("a failed settings commit restores the original kubeconfig and releases live clients", async (t) => {
  const h = createHarness(t);
  const url = await listen(h.server);
  h.configStore.save = () => {
    throw new Error("simulated settings failure");
  };
  const result = await put(url, h.cluster.id, { content: VALID_KUBECONFIG.replace("6443", "7443"), confirmation: { typedName: "demo cluster" }, identity: { displayName: "other", railLabel: "NEW" } });
  assert.equal(result.status, 500);
  const reopened = new ConfigStore(h.appDataRoot);
  assert.equal(reopened.readKubeconfig(h.cluster.id).content, VALID_KUBECONFIG);
  assert.equal(reopened.getCluster(h.cluster.id).displayName, "demo cluster");
  assert.equal(reopened.getCluster(h.cluster.id).railLabel, undefined);
  assert.deepEqual(h.released, [h.cluster.id]);
});

test("the editor rejects a broken active context before replacing the managed file", async (t) => {
  const h = createHarness(t);
  const url = await listen(h.server);
  for (const content of [
    VALID_KUBECONFIG.replace("current-context: demo", ""),
    VALID_KUBECONFIG.replace("current-context: demo", "current-context: absent"),
    VALID_KUBECONFIG.replace("cluster: demo", "cluster: absent"),
    VALID_KUBECONFIG.replace("user: demo", "user: absent"),
    VALID_KUBECONFIG + "  - name: demo\n    user: {}\n",
    VALID_KUBECONFIG + "  - name: inactive\n    user: {}\n  - name: inactive\n    user: {}\n",
    VALID_KUBECONFIG.replace("https://127.0.0.1:6443", '""'),
    VALID_KUBECONFIG.replace("contexts:", "contexts:\n  - name: demo\n    context: {cluster: demo}"),
  ]) {
    const response = await put(url, h.cluster.id, { content, confirmation: { typedName: "demo cluster" } });
    assert.equal(response.status, 400);
    assert.equal(response.body.detail.code, "INVALID_KUBECONFIG");
    assert.equal(h.configStore.readKubeconfig(h.cluster.id).content, VALID_KUBECONFIG);
  }
  assert.deepEqual(h.released, []);
  assert.equal(fs.existsSync(h.cluster.kubeconfigPath + ".bak"), false);
});
test("stale or missing revision preserves external changes and backup", async (t) => {
  const h = createHarness(t),
    base = await listen(h.server);
  const { revision } = await (await fetch(base + "/clusters/" + h.cluster.id + "/kubeconfig")).json();
  assert.match(revision, /^[a-f0-9]{64}$/);
  const file = h.cluster.kubeconfigPath;
  const external = VALID_KUBECONFIG.replace("6443", "7554");
  fs.writeFileSync(file, external);
  fs.writeFileSync(file + ".bak", "previous");
  for (const rev of [revision, undefined]) {
    const result = await put(base, h.cluster.id, { revision: rev, content: VALID_KUBECONFIG + "\n# mine", confirmation: { typedName: "demo cluster" } });
    assert.equal(result.status, 409);
  }
  assert.equal(fs.readFileSync(file, "utf8"), external);
  assert.equal(fs.readFileSync(file + ".bak", "utf8"), "previous");
});

test("committed kubeconfig survives a cleanup error and audit separates the outcomes", async (t) => {
  const h = createHarness(t, async () => {
    throw Error("fixture");
  });
  const base = await listen(h.server);
  const content = VALID_KUBECONFIG + "# changed";
  const res = await put(base, h.cluster.id, { content, confirmation: { typedName: "demo cluster" } });
  assert.equal(res.status, 200);
  assert.equal(res.body.cleanupFailed, true);
  assert.equal(fs.readFileSync(h.cluster.kubeconfigPath, "utf8"), content);
  assert.deepEqual(
    auditLines(h.appDataRoot)
      .slice(-2)
      .map((e) => [e.action, e.status]),
    [
      ["cluster.kubeconfig.update", "success"],
      ["cluster.kubeconfig.cleanup", "failed"],
    ],
  );
});

test("malformed certificate data cannot replace kubeconfig or rotate the backup", async (t) => {
  const h = createHarness(t),
    base = await listen(h.server);
  const r = await put(base, h.cluster.id, { content: VALID_KUBECONFIG.replace("server:", 'certificate-authority-data: "bad!"\n      server:'), confirmation: { typedName: "demo cluster" } });
  assert.equal(r.status, 400);
  assert.equal(fs.readFileSync(h.cluster.kubeconfigPath, "utf8"), VALID_KUBECONFIG);
  assert.equal(fs.existsSync(h.cluster.kubeconfigPath + ".bak"), false);
});
test("removing an imported fixture forgets its managed backup", (t) => {
  const h = createHarness(t),
    file = h.cluster.kubeconfigPath;
  fs.writeFileSync(file + ".bak", "fixture");
  h.configStore.removeCluster(h.cluster.id);
  assert.equal(fs.existsSync(file + ".bak"), false);
});

test("unsupported versions and conflicting TLS flags cannot replace a working profile", () => {
  assert.throws(() => validateKubeconfigDocument(VALID_KUBECONFIG.replace("v1", "v12")), KubeconfigEditError);
  assert.throws(
    () => validateKubeconfigDocument(VALID_KUBECONFIG.replace("      server:", "      insecure-skip-tls-verify: true\n      certificate-authority-data: Y2E=\n      server:")),
    KubeconfigEditError,
  );
});
test("a changed profile cannot silently reuse a cluster generation", async (t) => {
  const { ClusterHelper } = require("../dist/main/backend/clusterClient/helper");
  const helper = new ClusterHelper("unused", () => assert.fail("unexpected launch"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "profile-change-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "config");
  fs.writeFileSync(file, VALID_KUBECONFIG);
  helper.connectCluster("a", file);
  fs.writeFileSync(file, VALID_KUBECONFIG.replace("6443", "8443"));
  assert.throws(() => helper.connectCluster("a", file), /changed/);
  await assert.rejects(helper.listNamespaces("a"), /changed/);
  helper.disconnectCluster("a");
  helper.connectCluster("a", file);
  assert.equal(helper.profileChanged("a"), false);
  await helper.close();
});

test("failed kubeconfig save preserves the previous backup and active credentials", (t) => {
  const { configStore, cluster } = createHarness(t);
  const file = cluster.kubeconfigPath;
  const previous = VALID_KUBECONFIG.replace("6443", "7554");
  fs.writeFileSync(file + ".bak", previous);
  const { revision } = configStore.readKubeconfig(cluster.id);
  const before = fs.readdirSync(path.dirname(file));
  configStore.save = () => {
    throw new Error("metadata write failed");
  };
  assert.throws(() => configStore.writeKubeconfig(cluster.id, VALID_KUBECONFIG + "# changed", revision), /metadata write failed/);
  assert.equal(fs.readFileSync(file, "utf8"), VALID_KUBECONFIG);
  assert.equal(fs.readFileSync(file + ".bak", "utf8"), previous);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), before);
});

test("Go helper refuses a changed profile mapping even when the previous file is unchanged", async (t) => {
  const { ClusterHelper } = require("../dist/main/backend/clusterClient/helper");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "profile-remap-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let selected = path.join(dir, "original");
  fs.writeFileSync(selected, VALID_KUBECONFIG);
  const helper = new ClusterHelper(
    "unused",
    () => assert.fail("unexpected launch"),
    () => selected,
  );
  t.after(() => helper.close());
  helper.connectCluster("a", selected);
  selected = path.join(dir, "replacement");
  await assert.rejects(helper.listNamespaces("a"), { code: "KUBECONFIG_CHANGED" });
});
