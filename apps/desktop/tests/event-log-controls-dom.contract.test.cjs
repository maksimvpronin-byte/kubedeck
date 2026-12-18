const test = require("node:test");
const assert = require("node:assert/strict");
const { loadComponent, mount, React } = require("./helpers/dom.cjs");
const { EventLogControls, filterEventRows } = loadComponent("components/EventLogControls.tsx");

test("the journal retains every event unless Warnings only is selected", () => {
  const rows = [
    { name: "started", type: "Normal" },
    { name: "failed", type: "Warning" },
  ];
  assert.equal(filterEventRows(rows, false), rows);
  assert.deepEqual(filterEventRows(rows, true), [rows[1]]);
});

test("event filter and Problems shortcut are distinct actions", () => {
  const calls = [];
  const view = mount(
    React.createElement(EventLogControls, {
      total: 2,
      warnings: 1,
      warningOnly: false,
      onWarningOnly: (value) => calls.push(value),
      onOpenProblems: () => calls.push("problems"),
      t: (key) => key,
    }),
  );
  try {
    const buttons = view.all("button");
    assert.equal(buttons[0].getAttribute("aria-pressed"), "true");
    view.click(buttons[1]);
    view.click(buttons[2]);
    assert.deepEqual(calls, [true, "problems"]);
  } finally {
    view.unmount();
  }
});
