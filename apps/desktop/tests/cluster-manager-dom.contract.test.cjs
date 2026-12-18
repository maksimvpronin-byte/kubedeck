const test = require("node:test");
const assert = require("node:assert/strict");
const { loadComponent, mount, React, window } = require("./helpers/dom.cjs");
const { ClusterPanel } = loadComponent("components/ClusterPanel.tsx");

test("clusters open on double click, while Edit, Remove and drag use separate actions", async (t) => {
  const colima = { id: "colima", displayName: "Colima Local" };
  const other = { id: "other", displayName: "config" };
  const editing = [];
  const removed = [];
  const connected = [];
  const orders = [];
  const view = mount(
    React.createElement(ClusterPanel, {
      t: (key) => key,
      clusters: [colima, other],
      activeCluster: colima,
      connectedClusterIds: [colima.id],
      openingClusterId: null,
      importKubeconfig: () => {},
      openCluster: (cluster) => connected.push(cluster.id),
      removeCluster: (cluster) => removed.push(cluster.id),
      editKubeconfig: (cluster) => editing.push(cluster.id),
      reorderClusters: (clusters) => orders.push(clusters.map((cluster) => cluster.id)),
      reorderingClusters: false,
    }),
  );
  t.after(() => view.unmount());
  const press = (name) => view.click(view.all("button").find((button) => button.textContent.trim() === name));
  assert.deepEqual(
    view.all(".cluster-manager-label").map((chip) => chip.textContent),
    ["COLI", "CONF"],
  );
  assert.ok(!view.all("button").some((button) => /clusters.(open|connect|moveUp|moveDown)/.test(button.textContent)));
  press("clusters.edit");
  press("clusters.remove");
  assert.deepEqual(editing, ["colima"]);
  assert.deepEqual(removed, ["colima"]);
  const row = view.all(".cluster-manager-row .cluster-manager-grid")[1];
  view.click(row);
  view.doubleClick(view.all(".cluster-manager-row button").at(-2));
  assert.deepEqual(connected, []);
  view.doubleClick(row);
  assert.deepEqual(connected, ["other"]);
  function drag(target, type) {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { setData() {} } });
    React.act(() => target.dispatchEvent(event));
  }
  drag(view.all(".cluster-drag-handle")[1], "dragstart");
  drag(view.all(".cluster-manager-row")[0], "drop");
  assert.deepEqual(orders, [["other", "colima"]]);
});
