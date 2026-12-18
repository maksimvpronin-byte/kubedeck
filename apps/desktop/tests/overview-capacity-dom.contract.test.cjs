const test = require("node:test");
const assert = require("node:assert/strict");
const { loadComponent, mount, React } = require("./helpers/dom.cjs");
const { OverviewCapacityTable, capacityRows, capacityAttention } = loadComponent("components/OverviewCapacityTable.tsx");
const groups = Array.from({ length: 24 }, (_, index) => ({
  id: `group-${index + 1}`,
  name: `test-${index + 1}`,
  nodes: 1,
  readyNodes: 1,
  pressuredNodes: 0,
  cpu: { used: 95 - index, allocatable: 100, measuredNodes: 1 },
  memory: { used: 40, allocatable: 100, measuredNodes: 1 },
  storage: { allocatable: 100, measuredNodes: 0 },
}));
const fixture = () =>
  React.createElement(OverviewCapacityTable, {
    groups,
    name: (v) => v,
    format: (_m, v) => String(v),
    renderDetails: (r) => React.createElement("p", null, "Detailed " + r.name),
    t: (key) => ({ "overview.capacityShowAll": "All groups ({count})", "overview.capacityNoMetrics": "No data" })[key] ?? key,
  });
test("large capacity view starts at six, expands to all groups and opens a single detail", () => {
  const view = mount(fixture());
  try {
    assert.equal(view.all("tbody tr").length, 6);
    assert.ok(!view.first(".overview-capacity-group"));
    view.click(view.first(".overview-capacity-footer button"));
    assert.equal(view.all("tbody tr").length, 24);
    view.click(view.first("tbody tr th button"));
    assert.match(view.text(".overview-capacity-group"), /Detailed test-1/);
    assert.equal(view.all(".overview-capacity-group").length, 1);
    assert.match(view.text("tbody tr"), /No data/);
  } finally {
    view.unmount();
  }
});
test("search sees hidden groups and unavailable metrics do not sort ahead of measurements", () => {
  assert.deepEqual(
    capacityRows(groups, "test-24", "cpu", (s) => s).map((row) => row.name),
    ["test-24"],
  );
  const missing = { ...groups[0], name: "missing", cpu: { measuredNodes: 0 } };
  assert.equal(capacityRows([missing, ...groups], "", "cpu", (s) => s).at(-1), missing);
  assert.equal(capacityAttention([missing, ...groups])[0].group.name, "test-1");
});
