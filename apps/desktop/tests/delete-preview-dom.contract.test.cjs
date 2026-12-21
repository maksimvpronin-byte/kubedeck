const test = require("node:test");
const assert = require("node:assert/strict");
const { loadComponent, mount, React } = require("./helpers/dom.cjs");

const args = require("../dist/shared/resourceDelete.js");
const { BulkActionModals } = loadComponent("components/BulkActionModals.tsx", { "../../shared/resourceDelete": args });
const { resourceTree } = loadComponent("navigation.ts");
const { buildResourceActionPlan } = require("../dist/main/backend/routes/resourceActions.js");

test("bulk deletion shows the cluster and real flags but offers no executable command", () => {
  let confirmed = false;
  const view = mount(
    React.createElement(BulkActionModals, {
      bulkDelete: {
        resource: "pods",
        clusterId: "demo",
        clusterName: "Local",
        rows: [
          { namespace: "one", name: "pod-a" },
          { namespace: "two", name: "pod-b" },
        ],
      },
      nodeAction: null,
      t: (key) => key,
      onConfirmBulkDelete: () => {
        confirmed = true;
      },
    }),
  );
  try {
    assert.match(view.text(".bulk-delete-meta"), /Local/);
    assert.equal(view.text(".command-preview-block pre"), "--force --grace-period=0 --wait=false");
    assert.match(view.text(".bulk-delete-list"), /one\/pod-a/);
    assert.match(view.text(".bulk-delete-list"), /two\/pod-b/);
    assert.doesNotMatch(view.text(".confirm-body"), /kubectl delete/);
    assert.equal(view.first(".command-preview-block button"), null);
    assert.equal(confirmed, false);
  } finally {
    view.unmount();
  }
});

test("the normal delete plan covers resource groups and custom instances without forcing non-Pods", () => {
  const resources = [...new Set([...Object.values(resourceTree).flat(), "nodes", "events", "widgets.example.com"])].filter((name) => name !== "port-forwards");
  const clusterScoped = new Set([
    "nodes",
    "namespaces",
    "clusterroles",
    "clusterrolebindings",
    "persistentvolumes",
    "storageclasses",
    "priorityclasses",
    "runtimeclasses",
    "mutatingwebhookconfigurations",
    "validatingwebhookconfigurations",
    "customresourcedefinitions",
  ]);
  for (const resource of resources) {
    const namespace = clusterScoped.has(resource) ? "_cluster" : "test";
    const plan = buildResourceActionPlan({ clusterId: "local", resource, namespace, name: "demo" }, "delete");
    assert.deepEqual(plan.args, args.deleteArgs(resource, ["demo"], namespace));
    assert.equal(plan.args.includes("--force"), resource === "pods", resource);
    assert.equal(plan.args.includes("--grace-period=0"), resource === "pods", resource);
    assert.equal(plan.args.includes("-n"), namespace !== "_cluster", resource);
    assert.deepEqual(plan.authorizationChecks, [{ verb: "delete", resource, namespace }]);
  }
  assert.ok(resources.length > 30);
});

test("single Pod delete and restart identify the exact scope and show only their own flags", () => {
  const { ResourceActionConfirmModal } = loadComponent("components/PodDrawerModals.tsx", { "../../shared/resourceDelete": args });
  for (const [action, flags] of [
    ["delete", "--force --grace-period=0 --wait=false"],
    ["restart", "--wait=false"],
  ]) {
    for (const namespace of ["dev", "prod"]) {
      const view = mount(
        React.createElement(ResourceActionConfirmModal, {
          action,
          resource: "pods",
          clusterId: "local-colima",
          clusterName: "Colima Local",
          row: { name: "web-0", namespace },
          t: (key) => key,
        }),
      );
      try {
        assert.match(view.text(".bulk-delete-meta"), /Colima Local \(local-colima\)/);
        assert.ok(view.text(".bulk-delete-meta").endsWith(`drawer.modal.namespace: ${namespace}`));
        assert.equal(view.text(".confirm-body > code"), "pods/web-0");
        assert.equal(view.text(".command-preview-block pre"), flags);
        assert.doesNotMatch(view.text(".confirm-body"), /kubectl delete/);
        assert.equal(view.first(".command-preview-block button"), null);
      } finally {
        view.unmount();
      }
    }
  }
  const view = mount(
    React.createElement(ResourceActionConfirmModal, {
      action: "delete",
      resource: "nodes",
      clusterId: "local-colima",
      row: { name: "node-1" },
      t: (key) => key,
    }),
  );
  try {
    assert.match(view.text(".bulk-delete-meta"), /local-colima.*drawer.modal.clusterScoped/);
    assert.equal(view.text(".confirm-body > code"), "nodes/node-1");
  } finally {
    view.unmount();
  }
});

test("YAML confirmation identifies the cluster and namespace and offers no shell command", () => {
  const { YamlApplyConfirmModal } = loadComponent("components/PodDrawerModals.tsx", { "../../shared/resourceDelete": args });
  for (const ns of ["dev", "prod", "_cluster"]) {
    const view = mount(React.createElement(YamlApplyConfirmModal, { clusterId: "cluster-1", clusterName: "West", resource: "configmaps", row: { name: "web", namespace: ns }, t: (k) => k }));
    try {
      const text = view.text(".confirm-body");
      assert.match(text, /configmaps\/web/);
      assert.match(text, /West \(cluster-1\)/);
      assert.ok(text.includes(ns === "_cluster" ? "drawer.modal.clusterScoped" : "drawer.modal.namespace: " + ns));
      assert.doesNotMatch(text, /kubectl apply/);
    } finally {
      view.unmount();
    }
  }
});
