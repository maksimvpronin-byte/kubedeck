const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const {
  buildResourceActionPlan,
  handleResourceActionRequest,
  matchResourceActionRoute,
  normalizeNodeLabelChanges,
  requireResourceActionConfirmation,
} = require("../dist/main/backend/routes/resourceActions.js");
const { KubectlError } = require("../dist/main/backend/kubectl/errors.js");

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

function target(resource = "deployments", namespace = "default", name = "demo") {
  return { clusterId: "cluster-1", resource, namespace, name };
}

function confirmation(routeTarget, action, typedName = "") {
  return {
    uid: "demo-uid",
    clusterId: routeTarget.clusterId,
    action,
    resource: routeTarget.resource,
    namespace: routeTarget.namespace,
    name: routeTarget.name,
    typedName,
  };
}

test("resource action route, plans and confirmation contract", () => {
  assert.deepEqual(matchResourceActionRoute("POST", "/clusters/cluster-1/resources/deployments/default/demo/action"), target());
  assert.equal(matchResourceActionRoute("GET", "/clusters/cluster-1/resources/deployments/default/demo/action"), null);
  // A name kubectl would read as a flag never becomes an argument.
  assert.throws(() => matchResourceActionRoute("POST", "/clusters/cluster-1/resources/pods/default/--all/action"), { code: "INVALID_IDENTIFIER" });
  assert.throws(() => matchResourceActionRoute("POST", "/clusters/cluster-1/resources/pods/-A/demo/action"), { code: "INVALID_IDENTIFIER" });

  const deletePlan = buildResourceActionPlan(target("pods"), "delete");
  assert.deepEqual(deletePlan.args, ["delete", "pods", "demo", "--force", "--grace-period=0", "--wait=false", "-n", "default"]);
  assert.deepEqual(deletePlan.authorizationChecks, [
    {
      verb: "delete",
      resource: "pods",
      namespace: "default",
    },
  ]);
  const deploymentDeletePlan = buildResourceActionPlan(target(), "delete");
  assert.doesNotMatch(deploymentDeletePlan.args.join(" "), /--force|--grace-period/);

  const restartPlan = buildResourceActionPlan(target(), "restart");
  assert.deepEqual(restartPlan.args, ["rollout", "restart", "deployments/demo", "-n", "default"]);
  assert.deepEqual(restartPlan.authorizationChecks, [
    {
      verb: "patch",
      resource: "deployments",
      namespace: "default",
    },
  ]);

  const scalePlan = buildResourceActionPlan(target(), "scale", 3);
  assert.deepEqual(scalePlan.args, ["scale", "deployments/demo", "--replicas=3", "-n", "default"]);
  assert.equal(scalePlan.replicas, 3);

  const nodeTarget = target("nodes", "_cluster", "worker-1");
  const drainPlan = buildResourceActionPlan(nodeTarget, "drain");
  assert.deepEqual(drainPlan.args, ["drain", "worker-1", "--ignore-daemonsets", "--delete-emptydir-data", "--timeout=300s"]);
  assert.equal(drainPlan.timeoutSeconds, 330);
  assert.deepEqual(drainPlan.authorizationChecks, [
    { verb: "patch", resource: "nodes", namespace: "_cluster" },
    {
      verb: "create",
      resource: "pods/eviction",
      namespace: "_cluster",
      allNamespaces: true,
    },
  ]);

  // Running a CronJob by hand is creating one Job from its template: the
  // schedule is not touched, and the name comes from the caller so the command
  // the confirmation showed is the command that runs.
  const cronjobTarget = target("cronjobs", "default", "nightly");
  const triggerPlan = buildResourceActionPlan(cronjobTarget, "trigger", undefined, "nightly-manual-1750000000");
  assert.deepEqual(triggerPlan.args, ["create", "job", "nightly-manual-1750000000", "--from=cronjob/nightly", "-n", "default"]);
  assert.equal(triggerPlan.jobName, "nightly-manual-1750000000");
  assert.deepEqual(triggerPlan.authorizationChecks, [{ verb: "create", resource: "jobs", namespace: "default" }]);
  assert.throws(
    () => buildResourceActionPlan(target("deployments"), "trigger", undefined, "demo-manual-1"),
    (error) => error.code === "UNSUPPORTED_ACTION",
  );
  assert.throws(
    () => buildResourceActionPlan(cronjobTarget, "trigger"),
    (error) => error.code === "INVALID_JOB_NAME",
  );
  for (const invalid of ["-leading", "trailing-", "Upper", "with space", "a".repeat(64)]) {
    assert.throws(
      () => buildResourceActionPlan(cronjobTarget, "trigger", undefined, invalid),
      (error) => error.code === "INVALID_JOB_NAME",
      `${invalid} must be rejected as a job name`,
    );
  }
  // A CronJob that is not namespaced cannot produce a Job.
  assert.throws(
    () => buildResourceActionPlan(target("cronjobs", "_cluster", "nightly"), "trigger", undefined, "nightly-manual-1"),
    (error) => error.code === "INVALID_NAMESPACE",
  );
  // Mutating actions carry a typed confirmation; running a CronJob is one.
  assert.doesNotThrow(() => requireResourceActionConfirmation(confirmation(cronjobTarget, "trigger", "nightly"), cronjobTarget, triggerPlan));
  assert.throws(
    () => requireResourceActionConfirmation(confirmation(cronjobTarget, "trigger", ""), cronjobTarget, triggerPlan),
    (error) => error.code === "CONFIRMATION_TYPED_NAME_MISMATCH",
  );

  assert.doesNotThrow(() => requireResourceActionConfirmation(confirmation(target("pods"), "delete"), target("pods"), deletePlan));
  assert.doesNotThrow(() => requireResourceActionConfirmation(confirmation(target(), "restart", "demo"), target(), restartPlan));
  assert.throws(
    () => requireResourceActionConfirmation(confirmation(target(), "restart", "wrong"), target(), restartPlan),
    (error) => error.code === "CONFIRMATION_TYPED_NAME_MISMATCH",
  );
  assert.throws(
    () => buildResourceActionPlan(target("services"), "scale", 2),
    (error) => error.code === "UNSUPPORTED_ACTION",
  );
  assert.throws(
    () => buildResourceActionPlan(target(), "scale", -1),
    (error) => error.code === "INVALID_REPLICAS",
  );
});

test("resource action HTTP handler contract", async (t) => {
  const commands = [];
  const auditEvents = [];
  const invalidated = [];
  let denyNextAuthorization = false;
  let failNextAction = false;

  const configStore = {
    load() {
      return { settings: { kubectlPath: "kubectl" } };
    },
    getCluster(clusterId) {
      assert.equal(clusterId, "cluster-1");
      return { kubeconfigPath: "C:\\KubeDeck\\cluster-1.yaml" };
    },
  };

  const auditStore = {
    append(event) {
      auditEvents.push(event);
    },
  };

  const runner = {
    async run(command) {
      commands.push(command);
      if (command.args[0] === "auth") {
        return {
          ok: true,
          stdout: denyNextAuthorization ? "no\n" : "yes\n",
          stderr: "",
          commandPreview: `kubectl ${command.args.join(" ")}`,
          returnCode: 0,
        };
      }
      if (command.args[1] === "pods" && command.args[0] === "get") return { stdout: JSON.stringify({ items: [] }) };
      if (command.args[0] === "get") return { stdout: command.args.at(-1).includes("unschedulable") ? "demo-uid|true" : "demo-uid|17|" };
      if (failNextAction) {
        failNextAction = false;
        throw new KubectlError({
          code: "FORBIDDEN",
          message: "kubectl command failed",
          rawStderr: "forbidden",
          commandPreview: `kubectl ${command.args.join(" ")}`,
        });
      }
      return {
        ok: true,
        stdout: "action completed\n",
        stderr: "",
        commandPreview: `kubectl ${command.args.join(" ")}`,
        returnCode: 0,
      };
    },
  };

  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const handled = handleResourceActionRequest(
      request,
      response,
      pathname,
      configStore,
      auditStore,
      runner,
      () => {},
      async (clusterId) => invalidated.push(clusterId),
    );

    if (!handled) {
      response.statusCode = 404;
      response.end();
    }
  });

  const baseUrl = await listen(server);
  t.after(async () => close(server));

  const deploymentTarget = target();
  const restartResponse = await fetch(`${baseUrl}/clusters/cluster-1/resources/deployments/default/demo/action`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "restart",
      confirmation: confirmation(deploymentTarget, "restart", "demo"),
    }),
  });
  assert.equal(restartResponse.status, 200);
  assert.equal(await restartResponse.text(), "action completed\n");
  assert.deepEqual(commands[0].args, ["auth", "can-i", "patch", "deployments", "-n", "default"]);
  assert.equal(commands[1].args[0], "get");
  assert.equal(commands[2].args[0], "patch");
  const patch = JSON.parse(commands[2].args[5]);
  assert.deepEqual(patch.metadata, { uid: "demo-uid", resourceVersion: "17" });
  assert.ok(patch.spec.template.metadata.annotations["kubectl.kubernetes.io/restartedAt"]);
  assert.equal(auditEvents.at(-1).action, "resource.restart");
  assert.equal(auditEvents.at(-1).status, "success");
  assert.deepEqual(invalidated, ["cluster-1"]);

  const podsTarget = target("pods");
  const deleteResponse = await fetch(`${baseUrl}/clusters/cluster-1/resources/pods/default/demo/action`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "delete",
      confirmation: confirmation(podsTarget, "delete"),
    }),
  });
  assert.equal(deleteResponse.status, 200);
  assert.equal(JSON.parse(commands.at(-1).stdinText).preconditions.uid, "demo-uid");
  const restartPod = await fetch(baseUrl + "/clusters/cluster-1/resources/pods/default/demo/action", {
    method: "POST",
    body: JSON.stringify({ action: "restart", confirmation: confirmation(podsTarget, "restart", "demo") }),
  });
  assert.equal(restartPod.status, 200);
  assert.equal(JSON.parse(commands.at(-1).stdinText).gracePeriodSeconds, undefined);
  assert.equal(JSON.parse(commands.at(-1).stdinText).preconditions.uid, "demo-uid");
  assert.equal(auditEvents.at(-2).action, "resource.delete");

  const badScaleResponse = await fetch(`${baseUrl}/clusters/cluster-1/resources/deployments/default/demo/action`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "scale",
      replicas: 2,
      confirmation: confirmation(deploymentTarget, "scale", "wrong"),
    }),
  });
  assert.equal(badScaleResponse.status, 400);
  assert.equal((await badScaleResponse.json()).detail.code, "CONFIRMATION_TYPED_NAME_MISMATCH");

  denyNextAuthorization = true;
  const deniedResponse = await fetch(`${baseUrl}/clusters/cluster-1/resources/deployments/default/demo/action`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "restart",
      confirmation: confirmation(deploymentTarget, "restart", "demo"),
    }),
  });
  denyNextAuthorization = false;
  assert.equal(deniedResponse.status, 403);
  assert.equal((await deniedResponse.json()).detail.code, "KUBECTL_AUTH_DENIED");

  failNextAction = true;
  const failedResponse = await fetch(`${baseUrl}/clusters/cluster-1/resources/deployments/default/demo/action`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "restart",
      confirmation: confirmation(deploymentTarget, "restart", "demo"),
    }),
  });
  assert.equal(failedResponse.status, 502);
  assert.equal((await failedResponse.json()).detail.code, "FORBIDDEN");
  assert.equal(auditEvents.at(-1).status, "failed");

  const nodeTarget = target("nodes", "_cluster", "worker-1");
  const commandCountBeforeDrain = commands.length;
  const drainResponse = await fetch(`${baseUrl}/clusters/cluster-1/resources/nodes/_cluster/worker-1/action`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "drain",
      confirmation: confirmation(nodeTarget, "drain"),
    }),
  });
  assert.equal(drainResponse.status, 200);
  const drainCommands = commands.slice(commandCountBeforeDrain);
  assert.deepEqual(
    drainCommands.map((c) => c.args[0]),
    ["auth", "auth", "get", "get", "patch", "get", "get", "get", "get"],
  );
  assert.deepEqual(
    drainCommands.filter((command) => command.args[0] !== "get").map((command) => command.args),
    [
      ["auth", "can-i", "patch", "nodes"],
      ["auth", "can-i", "create", "pods", "--subresource=eviction", "--all-namespaces"],
      ["patch", "nodes", "worker-1", "--type=merge", "-p", JSON.stringify({ metadata: { uid: "demo-uid", resourceVersion: "17" }, spec: { unschedulable: true } })],
    ],
  );
  assert.ok(drainCommands.some((c) => c.args.includes("--field-selector=spec.nodeName=worker-1")));

  const commandCountBeforeLabel = commands.length;
  const labelResponse = await fetch(`${baseUrl}/clusters/cluster-1/resources/nodes/_cluster/worker-1/action`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "label",
      labels: { set: { disktype: "ssd" }, remove: ["gpu"] },
      confirmation: confirmation(nodeTarget, "label"),
    }),
  });
  assert.equal(labelResponse.status, 200);
  assert.deepEqual(
    commands
      .slice(commandCountBeforeLabel)
      .filter((command) => command.args[0] !== "get")
      .map((command) => command.args),
    [
      ["auth", "can-i", "patch", "nodes"],
      ["patch", "nodes", "worker-1", "--type=merge", "-p", JSON.stringify({ metadata: { uid: "demo-uid", resourceVersion: "17", labels: { disktype: "ssd", gpu: null } } })],
    ],
  );
  assert.equal(auditEvents.at(-1).action, "resource.label");
  assert.deepEqual(auditEvents.at(-1).extra, { labels: { set: { disktype: "ssd" }, remove: ["gpu"] } });

  // A label kubelet owns is refused before anything runs, whatever sent it.
  const commandCountBeforeProtected = commands.length;
  const protectedResponse = await fetch(`${baseUrl}/clusters/cluster-1/resources/nodes/_cluster/worker-1/action`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "label",
      labels: { set: { "kubernetes.io/hostname": "elsewhere" } },
      confirmation: confirmation(nodeTarget, "label"),
    }),
  });
  assert.equal(protectedResponse.status, 400);
  assert.equal((await protectedResponse.json()).detail.code, "PROTECTED_LABEL");
  assert.equal(commands.length, commandCountBeforeProtected);
  const originalRun = runner.run.bind(runner);
  const before = invalidated.length;
  runner.run = async (cmd) => {
    if (cmd.args.at(-1).includes("unschedulable") && cmd.args[0] === "get") throw new DOMException("interrupted", "AbortError");
    return originalRun(cmd);
  };
  const interrupted = await fetch(baseUrl + "/clusters/cluster-1/resources/nodes/_cluster/worker-1/action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "drain", confirmation: confirmation(nodeTarget, "drain") }),
  });
  assert.equal(interrupted.ok, false);
  assert.equal(invalidated.length, before + 1);
  assert.equal(auditEvents.at(-1).status, "unknown");
});

test("node label changes are validated before they become kubectl arguments", () => {
  const nodeTarget = target("nodes", "_cluster", "worker-1");
  const plan = buildResourceActionPlan(nodeTarget, "label", undefined, undefined, { set: { "example.com/rack": "r12", team: "" }, remove: ["gpu"] });
  assert.deepEqual(plan.args, ["label", "nodes", "worker-1", "example.com/rack=r12", "team=", "gpu-", "--overwrite"]);
  assert.deepEqual(plan.authorizationChecks, [{ verb: "patch", resource: "nodes", namespace: "_cluster" }]);
  assert.equal(plan.namespace, "_cluster");

  // A removal alone does not need --overwrite.
  assert.deepEqual(buildResourceActionPlan(nodeTarget, "label", undefined, undefined, { set: {}, remove: ["gpu"] }).args, ["label", "nodes", "worker-1", "gpu-"]);
  assert.throws(() => buildResourceActionPlan(target(), "label", undefined, undefined, { set: { a: "b" }, remove: [] }), { code: "UNSUPPORTED_ACTION" });

  const code = (labels) => {
    try {
      normalizeNodeLabelChanges(labels);
      return "ok";
    } catch (error) {
      return error.code;
    }
  };
  assert.equal(code(undefined), "INVALID_LABELS");
  assert.equal(code({ set: {}, remove: [] }), "INVALID_LABELS");
  assert.equal(code({ set: { gpu: "a100" }, remove: ["gpu"] }), "INVALID_LABELS");
  assert.equal(code({ set: { "--kubeconfig": "x" } }), "INVALID_LABEL_KEY");
  assert.equal(code({ remove: ["-n"] }), "INVALID_LABEL_KEY");
  assert.equal(code({ set: { "Example.com/rack": "r1" } }), "INVALID_LABEL_KEY");
  assert.equal(code({ set: { "a/b/c": "r1" } }), "INVALID_LABEL_KEY");
  assert.equal(code({ set: { team: "two words" } }), "INVALID_LABEL_VALUE");
  assert.equal(code({ set: { team: "-x" } }), "INVALID_LABEL_VALUE");
  assert.equal(code({ set: { team: "x".repeat(64) } }), "INVALID_LABEL_VALUE");
  assert.equal(code({ set: { team: 7 } }), "INVALID_LABEL_VALUE");
  assert.equal(code({ remove: ["kubernetes.io/arch"] }), "PROTECTED_LABEL");
  assert.equal(code({ set: { "node-role.kubernetes.io/worker": "", "topology.kubernetes.io/zone": "msk-a" } }), "ok");
});

const {
  chunkNames,
  changedNames,
  executeBulkResourceAction,
  handleBulkResourceActionRequest,
  matchBulkResourceActionRoute,
  parseBulkPayload,
} = require("../dist/main/backend/routes/bulkResourceActions.js");

function bulkHarness({ deny = () => false, fail = () => null } = {}) {
  const commands = [];
  const auditEvents = [];
  const configStore = {
    load: () => ({ settings: { kubectlPath: "kubectl" } }),
    getCluster: () => ({ kubeconfigPath: "/tmp/cluster-1.yaml" }),
  };
  const auditStore = { append: (event) => auditEvents.push(event) };
  const runner = {
    async run(command) {
      commands.push(command);
      const commandPreview = `kubectl ${command.args.join(" ")}`;
      if (command.args[0] === "auth") return { ok: true, stdout: deny(command.args) ? "no\n" : "yes\n", stderr: "", commandPreview, returnCode: 0 };
      // Let other workers start before this one finishes, as a real process would.
      await new Promise((resolve) => setImmediate(resolve));
      const failure = fail(command.args);
      if (failure)
        throw new KubectlError(
          { code: failure.code ?? "KUBECTL_COMMAND_FAILED", message: failure.code ? failure.stderr : "kubectl command failed", rawStderr: failure.stderr, commandPreview },
          failure.stdout ?? "",
        );
      return {
        ok: true,
        stdout:
          command.args[0] === "get" ? (command.args[1] === "pods" ? JSON.stringify({ items: [] }) : "uid-" + command.args[2] + (command.args.at(-1).includes("unschedulable") ? "|true" : "|17|")) : "",
        stderr: "",
        commandPreview,
        returnCode: 0,
      };
    },
  };
  return { commands, auditEvents, configStore, auditStore, runner };
}

function bulkBody(resource, action, targets) {
  targets = targets.map((x) => ({ uid: "uid-" + x.name, ...x }));
  return {
    action,
    targets,
    confirmation: { clusterId: "cluster-1", action, resource, targets: targets.map(({ namespace, name, uid }) => ({ namespace, name, uid })) },
  };
}

async function runBulk(harness, resource, action, targets) {
  const route = { clusterId: "cluster-1", resource };
  return executeBulkResourceAction(route, parseBulkPayload(bulkBody(resource, action, targets), route), harness.configStore, harness.auditStore, harness.runner);
}

test("bulk delete asks once per namespace and binds each write to its own UID", async () => {
  const harness = bulkHarness();
  const results = await runBulk(harness, "pods", "delete", [
    { namespace: "default", name: "a" },
    { namespace: "tools", name: "c" },
    { namespace: "default", name: "b" },
  ]);
  assert.deepEqual(
    harness.commands.map((command) => command.args),
    [
      ["auth", "can-i", "delete", "pods", "-n", "default"],
      ["auth", "can-i", "delete", "pods", "-n", "tools"],
      ...["default/a", "tools/c", "default/b"].map((pair) => {
        const [ns, name] = pair.split("/");
        return ["delete", "--raw", "/api/v1/namespaces/" + ns + "/pods/" + name, "-f", "-"];
      }),
    ],
  );
  for (const cmd of harness.commands.slice(2)) {
    const body = JSON.parse(cmd.stdinText);
    assert.equal(body.preconditions.uid, "uid-" + cmd.args[2].split("/").at(-1));
    assert.equal(body.gracePeriodSeconds, 0);
  }
  assert.deepEqual(
    results.map((result) => [result.namespace, result.name, result.ok]),
    [
      ["default", "a", true],
      ["tools", "c", true],
      ["default", "b", true],
    ],
  );
  assert.deepEqual(
    harness.auditEvents.map((event) => [event.action, event.status, event.namespace, event.name]),
    [
      ["resource.delete", "success", "default", "a"],
      ["resource.delete", "success", "tools", "c"],
      ["resource.delete", "success", "default", "b"],
    ],
  );

  // A cluster-scoped kind has no namespace flag at all.
  const scoped = bulkHarness();
  await runBulk(scoped, "namespaces", "delete", [
    { namespace: "_cluster", name: "one" },
    { namespace: "_cluster", name: "two" },
  ]);
  assert.deepEqual(scoped.commands.at(-1).args, ["delete", "--raw", "/api/v1/namespaces/two", "-f", "-"]);
});

test("a bulk delete reports each UID guarded result independently", async () => {
  const harness = bulkHarness({
    fail: (args) => (args[0] === "delete" && args[2].endsWith("/b") ? { code: "NOT_FOUND", stderr: 'Error from server (NotFound): pods "b" not found' } : null),
  });
  const results = await runBulk(harness, "pods", "delete", [
    { namespace: "default", name: "a" },
    { namespace: "default", name: "b" },
    { namespace: "default", name: "c" },
  ]);
  assert.deepEqual(
    results.map((result) => result.ok),
    [true, false, true],
  );
  assert.equal(results[1].error.code, "NOT_FOUND");
  assert.equal(results[1].error.message, 'Error from server (NotFound): pods "b" not found');
  assert.deepEqual(
    harness.auditEvents.map((event) => [event.name, event.status]),
    [
      ["a", "success"],
      ["b", "failed"],
      ["c", "success"],
    ],
  );

  // A command that failed before it reached any object fails all of them.
  const down = bulkHarness({ fail: (args) => (args[0] === "delete" ? { stderr: "connection refused" } : null) });
  const downResults = await runBulk(down, "pods", "delete", [
    { namespace: "default", name: "a" },
    { namespace: "default", name: "b" },
  ]);
  assert.deepEqual(
    downResults.map((result) => [result.ok, result.error.message]),
    [
      [false, "kubectl command failed"],
      [false, "kubectl command failed"],
    ],
  );
});

test("a refused permission fails only the objects that needed it", async () => {
  const harness = bulkHarness({ deny: (args) => args.includes("tools") });
  const results = await runBulk(harness, "pods", "delete", [
    { namespace: "default", name: "a" },
    { namespace: "tools", name: "c" },
  ]);
  assert.deepEqual(
    results.map((result) => [result.name, result.ok, result.error?.code]),
    [
      ["a", true, undefined],
      ["c", false, "KUBECTL_AUTH_DENIED"],
    ],
  );
  assert.equal(harness.commands.filter((command) => command.args[0] === "delete").length, 1);
});

function trackConcurrency(harness) {
  const state = { running: 0, peak: 0 };
  const run = harness.runner.run;
  harness.runner.run = async (command) => {
    state.running += 1;
    state.peak = Math.max(state.peak, state.running);
    try {
      return await run(command);
    } finally {
      state.running -= 1;
    }
  };
  return state;
}

const missingNode = (name) => (args) => (args[0] === "get" && args[2] === name ? { code: "NOT_FOUND", stderr: "missing node" } : null);
test("all guarded cordons settle before drain, bounded to five workers", async () => {
  const h = bulkHarness({ fail: missingNode("node-2") });
  const tracker = trackConcurrency(h);
  const nodes = Array.from({ length: 8 }, (_, i) => ({ name: "node-" + i, namespace: "_cluster" }));
  const results = await runBulk(h, "nodes", "drain", nodes);
  assert.equal(tracker.peak, 5);
  assert.deepEqual(
    results.filter((r) => !r.ok).map((r) => [r.name, r.error.code]),
    [["node-2", "NOT_FOUND"]],
  );
  const writes = h.commands.map((c) => c.args).filter((a) => a[0] === "patch" || a[1] === "pods");
  assert.deepEqual(
    writes.map((a) => a[0]),
    [...Array(8).fill("get"), ...Array(7).fill("patch"), ...Array(7).fill("get")],
  );
  assert.ok(writes.every((a) => !a.includes("node-2")));
  assert.equal(h.auditEvents.filter((e) => e.action === "resource.cordon").length, 8);
  assert.equal(h.auditEvents.filter((e) => e.action === "resource.drain").length, 7);
});
test("bulk labels cannot undo concurrent changes to scheduling labels", async () => {
  const h = bulkHarness();
  const run = h.runner.run;
  h.runner.run = async (cmd) => {
    const result = await run(cmd);
    if (cmd.args[0] === "get" && cmd.args.at(-1) === "json") {
      const name = cmd.args[2];
      result.stdout = JSON.stringify({ metadata: { uid: "uid-" + name, resourceVersion: "31", labels: { pool: name, unrelated: "new" } } });
    }
    return result;
  };
  const labels = { set: { pool: "general" }, remove: [], expected: { pool: "idle" } };
  const results = await runBulk(
    h,
    "nodes",
    "label",
    ["reserved", "idle"].map((name) => ({ namespace: "_cluster", name, labels })),
  );
  assert.equal(results[0].error?.code, "CONFLICT");
  assert.equal(results[1].ok, true);
  assert.deepEqual(
    h.commands.filter((c) => c.args[0] === "patch").map((c) => c.args[2]),
    ["idle"],
  );
});

test("bulk node actions share authorization but each patch has its own UID and version", async () => {
  for (const action of ["cordon", "uncordon", "label"]) {
    const h = bulkHarness({ fail: (a) => (a[0] === "patch" && a[2] === "bad" ? { code: "CONFLICT", stderr: "replaced" } : null) });
    const results = await runBulk(
      h,
      "nodes",
      action,
      ["ok", "bad", "old"].map((name) => ({ namespace: "_cluster", name, uid: name === "old" ? "gone" : "uid-" + name, labels: { set: { disk: "ssd" }, remove: ["gpu"] } })),
    );
    assert.deepEqual(
      results.map((r) => r.error?.code),
      [undefined, "CONFLICT", "CONFLICT"],
    );
    assert.equal(h.commands.filter((c) => c.args[0] === "auth").length, 1);
    const writes = h.commands.filter((c) => c.args[0] === "patch");
    assert.equal(writes.length, 2);
    for (const { args } of writes) {
      const patch = JSON.parse(args[5]);
      assert.equal(patch.metadata.uid, "uid-" + args[2]);
      assert.equal(patch.metadata.resourceVersion, "17");
      if (action === "label") assert.deepEqual(patch.metadata.labels, { disk: "ssd", gpu: null });
      else assert.equal(patch.spec.unschedulable, action === "cordon");
    }
    assert.equal(h.auditEvents.length, 3);
  }
});
test("drain excludes unreviewed Pods both before and after cordon", async () => {
  for (const arrival of [1, 2]) {
    const h = bulkHarness();
    const run = h.runner.run;
    let lists = 0;
    h.runner.run = async (command) => {
      const result = await run(command);
      if (command.args[1] === "pods" && ++lists === arrival) {
        const metadata = { uid: "replacement", resourceVersion: "8", namespace: "ns", name: "web", ownerReferences: [{ controller: true, kind: "ReplicaSet" }] };
        result.stdout = JSON.stringify({ items: [{ metadata, spec: { nodeName: "worker" } }] });
      }
      if (command.args[0] === "create") throw Error("unexpected eviction");
      return result;
    };
    const [result] = await runBulk(h, "nodes", "drain", [{ namespace: "_cluster", name: "worker", podUids: ["original"] }]);
    assert.equal(result.error?.code, "CONFLICT");
    assert.ok(!h.commands.some((c) => c.args[0] === "create"));
    if (arrival === 1) assert.ok(!h.commands.some((c) => c.args[0] === "patch"));
  }
});

test("a replacement after cordon is never drained", async () => {
  const h = bulkHarness();
  const run = h.runner.run;
  let reads = 0;
  h.runner.run = async (command) => {
    const result = await run(command);
    if (command.args[0] === "get" && command.args[1] === "nodes" && ++reads === 2) result.stdout = "other|18|";
    return result;
  };
  const [result] = await runBulk(h, "nodes", "drain", [{ namespace: "_cluster", name: "node" }]);
  assert.equal(result.error.code, "CONFLICT");
  assert.ok(!h.commands.some((c) => c.args[0] === "drain"));
});
test("a bulk request runs only what its confirmation lists", () => {
  const route = { clusterId: "cluster-1", resource: "pods" };
  const targets = [
    { namespace: "default", name: "a" },
    { namespace: "default", name: "b" },
  ];
  const code = (body) => {
    try {
      parseBulkPayload(body, route);
      return "ok";
    } catch (error) {
      return error.code;
    }
  };
  assert.equal(code(bulkBody("pods", "delete", targets)), "ok");
  const stale = bulkBody("pods", "delete", targets);
  stale.confirmation.targets[0].uid = "another";
  assert.equal(code(stale), "CONFIRMATION_TARGETS_MISMATCH");
  assert.equal(code(bulkBody("pods", "delete", [{ ...targets[0], uid: undefined }])), "UID_REQUIRED");
  assert.equal(code({ ...bulkBody("pods", "delete", targets), confirmation: bulkBody("pods", "delete", targets.slice(0, 1)).confirmation }), "CONFIRMATION_TARGETS_MISMATCH");
  assert.equal(code({ ...bulkBody("pods", "delete", targets), confirmation: bulkBody("pods", "delete", [...targets].reverse()).confirmation }), "CONFIRMATION_TARGETS_MISMATCH");
  assert.equal(code({ ...bulkBody("pods", "delete", targets), confirmation: undefined }), "CONFIRMATION_CLUSTER_MISMATCH");
  assert.equal(code({ ...bulkBody("pods", "delete", targets), confirmation: { ...bulkBody("pods", "delete", targets).confirmation, action: "drain" } }), "CONFIRMATION_ACTION_MISMATCH");
  assert.equal(code(bulkBody("pods", "delete", [targets[0], targets[0]])), "DUPLICATE_TARGET");
  assert.equal(code(bulkBody("pods", "restart", targets)), "UNSUPPORTED_ACTION");
  assert.equal(code(bulkBody("pods", "delete", [])), "INVALID_TARGETS");
  assert.equal(code(bulkBody("pods", "delete", [{ namespace: "default", name: "--all" }])), "INVALID_IDENTIFIER");
  assert.equal(code(bulkBody("pods", "delete", [{ namespace: "--all-namespaces", name: "a" }])), "INVALID_IDENTIFIER");
  assert.equal(code(bulkBody("nodes", "label", [{ namespace: "_cluster", name: "n", labels: { set: { "kubernetes.io/os": "x" } } }])), "PROTECTED_LABEL");

  assert.deepEqual(matchBulkResourceActionRoute("POST", "/clusters/cluster-1/resources/Pods/bulk-action"), route);
  assert.equal(matchBulkResourceActionRoute("GET", "/clusters/cluster-1/resources/pods/bulk-action"), null);
  assert.equal(matchBulkResourceActionRoute("POST", "/clusters/cluster-1/resources/pods/default/a/action"), null);

  assert.deepEqual(
    chunkNames(Array.from({ length: 120 }, (_, index) => `p${index}`)).map((chunk) => chunk.length),
    [50, 50, 20],
  );
  assert.deepEqual(
    chunkNames(Array.from({ length: 40 }, (_, index) => `${"x".repeat(250)}${index}`)).map((chunk) => chunk.length),
    [31, 9],
  );
  assert.deepEqual([...changedNames("pod/a\ndeployment.apps/web\r\n\n")], ["a", "web"]);
  assert.deepEqual([...changedNames("node/n1 cordoned\nnode/n2 already uncordoned (server dry run)\nWarning: something\n")], ["n1", "n2"]);
});

test("bulk action HTTP handler answers with a result per object", async (t) => {
  const harness = bulkHarness({ fail: missingNode("node-2") });
  const invalidated = [];
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    if (
      !handleBulkResourceActionRequest(
        request,
        response,
        pathname,
        harness.configStore,
        harness.auditStore,
        harness.runner,
        () => {},
        async (id) => invalidated.push(id),
      )
    ) {
      response.statusCode = 404;
      response.end();
    }
  });
  const baseUrl = await listen(server);
  t.after(async () => close(server));

  const nodes = ["node-1", "node-2"].map((name) => ({ namespace: "_cluster", name }));
  const response = await fetch(`${baseUrl}/clusters/cluster-1/resources/nodes/bulk-action`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(bulkBody("nodes", "cordon", nodes)),
  });
  assert.equal(response.status, 200);
  const { results } = await response.json();
  assert.deepEqual(
    results.map((result) => [result.name, result.ok]),
    [
      ["node-1", true],
      ["node-2", false],
    ],
  );
  assert.deepEqual(invalidated, ["cluster-1"]);

  const before = harness.commands.length;
  const refused = await fetch(`${baseUrl}/clusters/cluster-1/resources/pods/bulk-action`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(bulkBody("pods", "cordon", [{ namespace: "default", name: "a" }])),
  });
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).detail.code, "UNSUPPORTED_ACTION");
  assert.equal(harness.commands.length, before);
});

test("guarded deletes use built-in paths or discovery without object get permission", async () => {
  const { guardedDelete } = require("../dist/main/backend/routes/guardedDelete.js");
  const { configStore } = bulkHarness();
  const writes = [];
  const runner = {
    run: async (cmd) => {
      if (cmd.args[0] === "api-resources") return { stdout: "NAME SHORTNAMES APIVERSION NAMESPACED KIND VERBS\nwidgets example.io/v2 true Widget [list delete]\n" };
      assert.equal(cmd.args[0], "delete");
      assert.equal(JSON.parse(cmd.stdinText).preconditions.uid, "uid-1");
      writes.push(cmd.args[2]);
      return { commandPreview: "fixture" };
    },
  };
  const run = (resource, namespace = "dev") => guardedDelete(configStore, runner, { clusterId: "discovery-test", resource, namespace, name: "web" }, "uid-1", false);
  for (const resource of ["deployments", "deployment.apps", "widgets.example.io"]) await run(resource);
  await run("clusterroles", "_cluster");
  await assert.rejects(run("deployments", "_cluster"));
  await assert.rejects(run("widgets.other.io"));
  assert.deepEqual(writes, [
    "/apis/apps/v1/namespaces/dev/deployments/web",
    "/apis/apps/v1/namespaces/dev/deployments/web",
    "/apis/example.io/v2/namespaces/dev/widgets/web",
    "/apis/rbac.authorization.k8s.io/v1/clusterroles/web",
  ]);
});

test("all non-delete actions reject a replacement and a missing UID before writing", async () => {
  const { runConfirmedAction } = require("../dist/main/backend/routes/resourceActions.js");
  for (const [resource, action] of [
    ["nodes", "cordon"],
    ["nodes", "uncordon"],
    ["nodes", "drain"],
    ["nodes", "label"],
    ["deployments", "scale"],
    ["deployments", "restart"],
    ["cronjobs", "trigger"],
  ]) {
    const h = bulkHarness();
    const route = { ...target(resource, resource === "nodes" ? "_cluster" : "default"), uid: "before" };
    const plan = buildResourceActionPlan(route, action, 1, "manual", { set: { x: "y" }, remove: [] });
    assert.throws(() => requireResourceActionConfirmation({ ...confirmation(route, action, route.name), uid: undefined }, route, plan), { code: "UID_REQUIRED" });
    const calls = [];
    h.runner.run = async (c) => {
      calls.push(c.args[0]);
      return { stdout: action === "trigger" ? JSON.stringify({ metadata: { uid: "after" } }) : "after|5|" };
    };
    await assert.rejects(runConfirmedAction(h.configStore, h.runner, route, plan), (e) => e.info?.code === "CONFLICT");
    assert.deepEqual(calls, ["get"]);
  }
});

test("a changed workload generation blocks stale scale, restart and manual Job confirmations", async () => {
  const { runConfirmedAction } = require("../dist/main/backend/routes/resourceActions.js");
  for (const action of ["trigger", "scale", "redeploy"]) {
    const h = bulkHarness();
    const route = { ...target(action === "trigger" ? "cronjobs" : "deployments", "default", "daily"), uid: "same", generation: 3 };
    const plan = buildResourceActionPlan(route, action, 0, "manual");
    h.runner.run = async (command) => {
      h.commands.push(command);
      const cron = { metadata: { uid: "same", namespace: "default", name: "daily", generation: 4 }, spec: { jobTemplate: { spec: { parallelism: 100 } } } };
      return { stdout: action === "trigger" ? JSON.stringify(cron) : "same|10|false|4" };
    };
    await assert.rejects(runConfirmedAction(h.configStore, h.runner, route, plan), (e) => e.info?.code === "CONFLICT");
    assert.deepEqual(
      h.commands.map((c) => c.args[0]),
      ["get"],
    );
  }
});

test("manual Job creation uses the checked template without resolving the CronJob twice", async () => {
  const { runConfirmedAction } = require("../dist/main/backend/routes/resourceActions.js");
  const h = bulkHarness(),
    route = { ...target("cronjobs", "default", "daily"), uid: "before" };
  const plan = buildResourceActionPlan(route, "trigger", undefined, "manual");
  const commands = [];
  h.runner.run = async (command) => {
    commands.push(command);
    return {
      stdout: JSON.stringify({
        apiVersion: "batch/v1",
        metadata: { uid: "before", name: "daily", namespace: "default" },
        spec: { jobTemplate: { metadata: { labels: { job: "daily" } }, spec: { parallelism: 3 } } },
      }),
    };
  };
  await runConfirmedAction(h.configStore, h.runner, route, plan);
  assert.deepEqual(commands[1].args, ["create", "-f", "-"]);
  const job = JSON.parse(commands[1].stdinText);
  assert.equal(job.metadata.ownerReferences[0].uid, "before");
  assert.equal(job.metadata.labels.job, "daily");
  assert.equal(job.spec.parallelism, 3);
});

test("drain protects a Pod orphaned between the inventory and eviction", async () => {
  const h = bulkHarness();
  const run = h.runner.run;
  let wouldEvict = false;
  h.runner.run = async (cmd) => {
    const result = await run(cmd);
    if (cmd.args[1] === "pods") {
      const metadata = { uid: "p", name: "pod", namespace: "ns", resourceVersion: "17", ownerReferences: [{ kind: "ReplicaSet", controller: true }] };
      result.stdout = JSON.stringify({ items: [{ metadata, spec: { nodeName: "node" } }] });
    }
    if (cmd.args[0] === "create") {
      // The controller reference was removed at version 18, without changing UID.
      const { preconditions } = JSON.parse(cmd.stdinText).deleteOptions;
      wouldEvict = !preconditions.resourceVersion || preconditions.resourceVersion === "18";
      throw new KubectlError({ code: "CONFLICT", message: "version changed", rawStderr: "", commandPreview: "" });
    }
    return result;
  };
  const [result] = await runBulk(h, "nodes", "drain", [{ namespace: "_cluster", name: "node", podUids: ["p"] }]);
  assert.equal(result.error.code, "CONFLICT");
  assert.equal(wouldEvict, false);
  assert.equal(h.commands.filter((c) => c.args[0] === "create").length, 1);
});

test("drain checks the node between evictions, binds Pod UID and stops on replacement", async () => {
  const { guardedDrain } = require("../dist/main/backend/routes/guardedDrain.js");
  const h = bulkHarness(),
    evictions = [];
  let checks = 0;
  const pod = (name, kind) => ({ metadata: { name, namespace: "shop", uid: "pod-" + name, resourceVersion: "17", ownerReferences: [{ controller: true, kind }] }, spec: { nodeName: "worker" } });
  const runner = {
    run: async (cmd) => {
      if (cmd.args[1] === "nodes") return { stdout: ++checks === 4 ? "another|true" : "original|true" };
      if (cmd.args[1] === "pods") return { stdout: JSON.stringify({ items: [pod("ds", "DaemonSet"), pod("app", "ReplicaSet"), pod("another", "ReplicaSet")] }) };
      assert.deepEqual(cmd.args, ["create", "--raw", "/api/v1/namespaces/shop/pods/app/eviction", "-f", "-"]);
      evictions.push(JSON.parse(cmd.stdinText));
      return { stdout: "" };
    },
  };
  await assert.rejects(guardedDrain(h.configStore, runner, { clusterId: "cluster-1", name: "worker", uid: "original" }), (err) => err.info.code === "CONFLICT");
  assert.deepEqual(evictions, [
    { kind: "Eviction", apiVersion: "policy/v1", metadata: { namespace: "shop", name: "app" }, deleteOptions: { preconditions: { uid: "pod-app", resourceVersion: "17" } } },
  ]);
});
test("the guard refuses a changed Pod before a CLI session", async () => {
  const { verifyLiveUid } = require("../dist/main/backend/routes/guardedDelete.js");
  const h = bulkHarness();
  await assert.rejects(verifyLiveUid(h.configStore, h.runner, { clusterId: "cluster-1", resource: "pods", name: "demo", namespace: "default", uid: "gone" }, new AbortController().signal), {
    code: "UID_MISMATCH",
  });
  assert.deepEqual(
    h.commands.map((c) => c.args[0]),
    ["get"],
  );
});

test("inventory failure prevents cordon and eviction", async () => {
  const h = bulkHarness({ fail: (a) => (a[1] === "pods" ? { code: "FORBIDDEN", stderr: "list denied" } : null) });
  const [result] = await runBulk(h, "nodes", "drain", [{ namespace: "_cluster", name: "worker" }]);
  assert.equal(result.error.code, "FORBIDDEN");
  assert.ok(h.commands.every((c) => ["get", "auth"].includes(c.args[0])));
});

test("bulk cancellation stops queued deletes without cancelling dispatched writes", async () => {
  const h = bulkHarness();
  const controller = new AbortController();
  const run = h.runner.run;
  h.runner.run = async (command) => {
    const result = await run(command);
    if (command.args[0] === "delete") controller.abort();
    return result;
  };
  const route = { clusterId: "cluster-1", resource: "pods" };
  const targets = Array.from({ length: 12 }, (_, i) => ({ name: "pod-" + i, namespace: "default" }));
  const payload = parseBulkPayload(bulkBody("pods", "delete", targets), route);
  const results = await executeBulkResourceAction(route, payload, h.configStore, h.auditStore, h.runner, controller.signal);
  assert.equal(h.commands.filter((c) => c.args[0] === "delete").length, 5);
  assert.equal(results.filter((item) => item.ok).length, 5);
  assert.ok(results.slice(5).every((item) => item.error.code === "KUBECTL_CANCELLED"));
});
