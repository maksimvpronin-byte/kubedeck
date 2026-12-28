// The resource table, rendered and clicked on.
//
// These replace grep contracts: what a row does when it is clicked, what
// happens to a selection when the rows are replaced by a refresh, and what the
// filter and the empty state do. Every one of them used to be a regular
// expression over ResourceTable.tsx, or nothing at all.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadComponent, mount, React, window } = require("./helpers/dom.cjs");

// react-dom is passed through for the columns menu, which is portalled into the body.
const { ResourceTable } = loadComponent("components/ResourceTable.tsx", { "react-dom": require("react-dom") });

const COLUMNS = [
  { key: "name", label: "Name" },
  { key: "namespace", label: "Namespace" },
  { key: "phase", label: "Status" },
];

function pod(name, namespace = "default", phase = "Running") {
  return { uid: `uid-${namespace}-${name}`, name, namespace, phase };
}

// Sorted by the first column, so the table shows api-server, cache, worker.
const DEFAULT_ROWS = [pod("api-server"), pod("worker", "tools"), pod("cache", "tools", "Pending")];

let stateKeys = 0;

function table(props = {}) {
  stateKeys += 1;
  return React.createElement(ResourceTable, {
    title: "Pods",
    rows: DEFAULT_ROWS,
    columns: COLUMNS,
    loading: false,
    onRefresh: () => {},
    filterLabel: "Filter",
    refreshLabel: "Refresh",
    // A fresh key per test: column widths and hidden columns are persisted.
    stateKey: props.stateKey ?? `pods-${stateKeys}`,
    ...props,
  });
}

test("table autosave preserves unreadable preferences when the table closes", () => {
  const key = "kubedeck.uiState.v1";
  const previous = window.localStorage.getItem(key);
  const unreadable = '{"tableViews":{"pods":[';
  try {
    window.localStorage.setItem(key, unreadable);
    const view = mount(table());
    view.unmount();
    assert.equal(window.localStorage.getItem(key), unreadable);
  } finally {
    if (previous === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, previous);
  }
});

test("the table renders a row per resource, with the cells its columns name", () => {
  const view = mount(table());
  try {
    assert.deepEqual(view.rowNames(), ["api-server", "cache", "worker"]);
    const cells = [...view.rows()[0].querySelectorAll("td:not(.filler-col)")].map((cell) => cell.textContent.trim());
    assert.deepEqual(cells.slice(1), ["api-server", "default", "Running"]);
    assert.equal(view.text(".resource-table-header"), "Pods");
    assert.match(view.text(".table-footer > span"), /^Rows 1-3 of 3/);
  } finally {
    view.unmount();
  }
});

test("a click opens a row, a double click pins it, and the namespace pill does neither", () => {
  const opened = [];
  const pinned = [];
  const namespaces = [];
  const view = mount(
    table({
      onOpen: (row) => opened.push(row.name),
      onPin: (row) => pinned.push(row.name),
      onNamespaceClick: (namespace) => namespaces.push(namespace),
    }),
  );
  try {
    view.click(view.rows()[0]);
    assert.deepEqual(opened, ["api-server"]);

    view.doubleClick(view.rows()[2]);
    assert.deepEqual(pinned, ["worker"]);

    // The pill switches the namespace selection; opening the drawer as well
    // would take the user somewhere they did not ask to go.
    const openedBefore = opened.length;
    view.click(view.first("tbody tr .namespace-pill"));
    assert.deepEqual(namespaces, ["default"]);
    assert.equal(opened.length, openedBefore);
  } finally {
    view.unmount();
  }
});

test("selecting rows drives the bulk action, and the header checkbox takes the page", () => {
  const deleted = [];
  const view = mount(table({ onBulkDelete: (rows) => deleted.push(rows.map((row) => row.name)) }));
  try {
    view.toggle(view.all("tbody .select-col input")[0]);
    view.toggle(view.all("tbody .select-col input")[2]);
    assert.deepEqual(view.checkedRowNames(), ["api-server", "worker"]);

    const bulk = view.all(".danger-btn").find((button) => button.textContent.includes("Delete selected"));
    assert.ok(bulk, "the bulk delete button appears once something is selected");
    assert.match(bulk.textContent, /\(2\)/);
    view.click(bulk);
    // It hands over the rows themselves, in the order the table shows them.
    assert.deepEqual(deleted, [["api-server", "worker"]]);

    view.toggle(view.first("thead .select-col input"));
    assert.deepEqual(view.checkedRowNames(), ["api-server", "cache", "worker"], "the header checkbox selects the whole page");

    view.toggle(view.first("thead .select-col input"));
    assert.deepEqual(view.checkedRowNames(), [], "and clears it again");
    assert.equal(
      view.all(".danger-btn").some((button) => button.textContent.includes("Delete selected")),
      false,
      "with nothing selected the bulk action goes away",
    );
  } finally {
    view.unmount();
  }
});

test("a refresh keeps the selection, and drops only the rows that are gone", () => {
  // A refresh replaces rows within the same resource. Switching resources clears selection.
  const view = mount(table({ stateKey: "pods-refresh" }));
  try {
    view.toggle(view.all("tbody .select-col input")[0]);
    view.toggle(view.all("tbody .select-col input")[1]);
    assert.deepEqual(view.checkedRowNames(), ["api-server", "cache"]);

    // A refresh replaces every row object, as a list load does.
    view.update(table({ rows: DEFAULT_ROWS.map((row) => ({ ...row })), stateKey: "pods-refresh" }));
    assert.deepEqual(view.checkedRowNames(), ["api-server", "cache"], "the selection survives a refresh that changed nothing");

    // One selected row is deleted from the cluster, the other is not.
    view.update(table({ rows: [{ ...DEFAULT_ROWS[0] }, { ...DEFAULT_ROWS[1] }], stateKey: "pods-refresh" }));
    assert.deepEqual(view.checkedRowNames(), ["api-server"], "a row that is gone leaves the selection with it");
  } finally {
    view.unmount();
  }
});

test("the filter narrows the rows and the empty state offers to clear it", () => {
  const view = mount(table());
  try {
    view.type(view.first(".table-filter input"), "work");
    assert.deepEqual(view.rowNames(), ["worker"]);
    assert.match(view.text(".table-footer > span"), /^Rows 1-1 of 1 · total: 3/);

    view.type(view.first(".table-filter input"), "nothing-matches-this");
    assert.equal(view.rows().length, 0);
    const empty = view.first(".empty-state");
    assert.ok(empty, "an empty result explains itself");
    assert.match(empty.textContent, /filter/i);

    view.click([...empty.querySelectorAll("button")].find((button) => button.textContent.includes("Clear filter")));
    assert.deepEqual(view.rowNames(), ["api-server", "cache", "worker"], "clearing the filter brings the rows back");
  } finally {
    view.unmount();
  }
});

test("the filter searches every column, not only the name", () => {
  const view = mount(table());
  try {
    view.type(view.first(".table-filter input"), "tools");
    assert.deepEqual(view.rowNames(), ["cache", "worker"]);

    view.type(view.first(".table-filter input"), "pending");
    assert.deepEqual(view.rowNames(), ["cache"], "and it is case-insensitive");
  } finally {
    view.unmount();
  }
});

test("a column header sorts, and clicking it again reverses", () => {
  const view = mount(table());
  try {
    assert.deepEqual(view.rowNames(), ["api-server", "cache", "worker"]);

    const nameHeader = view.all("thead th button.table-sort-button").find((button) => button.textContent.includes("Name"));
    view.click(nameHeader);
    assert.deepEqual(view.rowNames(), ["worker", "cache", "api-server"]);
    assert.equal(nameHeader.closest("th").getAttribute("aria-sort"), "descending");

    view.click(nameHeader);
    assert.deepEqual(view.rowNames(), ["api-server", "cache", "worker"]);
    assert.equal(nameHeader.closest("th").getAttribute("aria-sort"), "ascending");
  } finally {
    view.unmount();
  }
});

test("opening a pod keeps the restart count, sort direction, and order in the compact table", (t) => {
  let resizeTable;
  const ResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(callback) {
      this.callback = callback;
    }
    observe(element) {
      if (element.classList.contains("resource-table-panel")) {
        resizeTable = (width) => this.callback([{ contentRect: { width } }]);
      }
    }
    disconnect() {}
  };
  t.after(() => {
    globalThis.ResizeObserver = ResizeObserver;
  });

  const rows = [
    { ...pod("api"), restarts: 2 },
    { ...pod("cache"), restarts: 10, oomKillDetails: "cache: last termination OOMKilled · exit 137" },
    { ...pod("worker"), restarts: 3 },
  ];
  const opened = [];
  const view = mount(
    table({
      columns: [...COLUMNS, { key: "restarts", label: "Restarts" }],
      rows,
      onOpen: (row) => {
        opened.push(row.name);
        resizeTable(500);
      },
    }),
  );
  t.after(() => view.unmount());
  React.act(() => resizeTable(1200));
  const restartHeader = () => view.all("thead th button.table-sort-button").find((button) => button.textContent.includes("Restarts"));
  view.click(restartHeader());
  view.click(restartHeader());
  assert.deepEqual(view.rowNames(), ["cache", "worker", "api"]);

  view.click(view.rows()[0]);
  assert.deepEqual(opened, ["cache"]);
  assert.equal(restartHeader()?.closest("th").getAttribute("aria-sort"), "descending");
  assert.deepEqual(view.rowNames(), ["cache", "worker", "api"]);
  assert.equal(view.first(".restart-failure-reason").closest("td").textContent, "10 · OOMKilled");

  React.act(() => resizeTable(1200));
  assert.equal(restartHeader().closest("th").getAttribute("aria-sort"), "descending");
  view.type(view.first(".table-filter input"), "OOMKilled");
  assert.deepEqual(view.rowNames(), ["cache"]);
});

test("an empty list says so, and says something else once a filter is to blame", () => {
  const view = mount(table({ rows: [] }));
  try {
    assert.equal(view.rows().length, 0);
    const empty = view.first(".empty-state");
    assert.ok(empty);
    assert.doesNotMatch(empty.textContent, /Clear filter/, "there is no filter to clear");
  } finally {
    view.unmount();
  }
});

test("loading, a failed load and an empty list are three different things on screen", () => {
  const retries = [];
  const view = mount(table({ rows: [], loading: true }));
  try {
    assert.equal(view.text(".empty-state h3"), "Loading...", "a first load is not an empty list");

    view.update(
      table({
        stateKey: "pods-states",
        rows: [],
        loading: false,
        loadError: { message: 'deployments.apps is forbidden: User "dev" cannot list resource "deployments"' },
        onRefresh: () => retries.push(1),
      }),
    );
    const failure = view.first(".resource-table-load-error");
    assert.ok(failure, "a failed load says it failed");
    assert.match(failure.textContent, /could not be loaded/);
    assert.match(failure.textContent, /forbidden/);
    assert.doesNotMatch(view.container.textContent, /No resources to display/, "and not that there is nothing there");
    view.click(failure.querySelector("button"));
    assert.equal(retries.length, 1);

    view.update(table({ stateKey: "pods-states", rows: [], loading: false, loadError: null }));
    assert.equal(view.text(".empty-state h3"), "No resources to display");
  } finally {
    view.unmount();
  }
});

test("a refresh of rows already on screen keeps them and says it is updating", () => {
  const view = mount(table({ loading: true }));
  try {
    assert.deepEqual(view.rowNames(), ["api-server", "cache", "worker"]);
    assert.match(view.text(".resource-table-updating"), /updating/);
    assert.ok(!view.first(".empty-state"), "rows on screen are not an empty list");
    view.update(table({ stateKey: view.stateKey, loading: false }));
    assert.ok(!view.first(".resource-table-updating"), "the marker goes once the refresh is done");
  } finally {
    view.unmount();
  }
});

test("the log stream URL carries what the tab is showing, and the session token", () => {
  const { ApiClient } = loadComponent("api.ts");
  const api = new ApiClient("http://127.0.0.1:7788", "session-token");

  const url = new URL(api.podLogsStreamUrl("cluster-1", "tools", "api-server", { container: "app", tail: 200, timestamps: true }));
  assert.equal(url.protocol, "ws:", "the stream is a WebSocket, not a poll");
  assert.equal(url.pathname, "/clusters/cluster-1/pods/tools/api-server/logs/stream");
  assert.equal(url.searchParams.get("container"), "app");
  assert.equal(url.searchParams.get("tail"), "200");
  assert.equal(url.searchParams.get("timestamps"), "true");
  assert.equal(url.searchParams.get("previous"), null, "what was not asked for is not sent");
  assert.equal(url.searchParams.get("token"), "session-token");

  // The batches the stream sends are what the tab appends.
  assert.deepEqual(api.parsePodLogsStreamMessage('{"type":"lines","lines":["a","b"]}'), { type: "lines", lines: ["a", "b"] });
  assert.equal(api.parsePodLogsStreamMessage("not json"), null);
  assert.equal(api.parsePodLogsStreamMessage('{"lines":[]}'), null, "a message without a type is not one");
});

test("a page far past the threshold keeps only the rows near the viewport in the DOM", async () => {
  const { window } = require("./helpers/dom.cjs");
  const many = Array.from({ length: 1000 }, (_, index) => pod(`pod-${String(index).padStart(4, "0")}`));
  const view = mount(table({ rows: many, stateKey: "pods-virtual" }));

  try {
    const scroll = view.first(".table-scroll");
    // jsdom has no layout, so the table is told how tall it and its rows are -
    // which is exactly what the component measures at runtime.
    Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 560 });
    let scrollTop = 0;
    Object.defineProperty(scroll, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value) => {
        scrollTop = value;
      },
    });
    window.HTMLTableRowElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
      return { height: this.className === "virtual-spacer" ? Number(this.style.height.replace("px", "")) || 0 : 28, width: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON() {} };
    };

    const settle = async () => {
      await React.act(async () => {
        scroll.dispatchEvent(new window.Event("scroll", { bubbles: false }));
        await new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
      });
    };

    // The default page is 200 rows and renders whole; virtualization is for
    // the page sizes somebody chose on purpose.
    const pageSize = view.first(".table-footer select");
    React.act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value").set;
      setter.call(pageSize, "1000");
      pageSize.dispatchEvent(new window.Event("change", { bubbles: true }));
    });

    await settle();
    const rendered = () => view.all("tbody tr:not(.virtual-spacer)");
    const spacers = () => view.all("tbody tr.virtual-spacer");

    assert.ok(rendered().length > 0 && rendered().length < 100, `expected a window of rows, rendered ${rendered().length} of 1000`);
    assert.equal(view.rowNames()[0], "pod-0000", "the top of the page is where it starts");
    // The rows that are not rendered are still accounted for, so the scrollbar
    // and the page size mean the same thing they always did.
    const heights = spacers().map((row) => Number(row.style.height.replace("px", "")));
    assert.equal(heights.reduce((sum, value) => sum + value, 0) + rendered().length * 28, 1000 * 28, "the spacers hold exactly the height of the rows that are not rendered");

    // Scrolled into the middle, the window follows the viewport.
    scroll.scrollTop = 28 * 500;
    await settle();
    const names = view.all("tbody tr:not(.virtual-spacer)").map((row) => row.querySelectorAll("td")[1].textContent.trim());
    assert.ok(names[0] > "pod-0400" && names[0] < "pod-0500", `expected the window to follow the scroll, got ${names[0]}`);
    assert.ok(names.includes("pod-0500"));
  } finally {
    view.unmount();
  }
});

test("the default page is 200 rows, and 2000 is on offer without being the default", () => {
  // Replaces a grep contract that read PAGE_SIZE_OPTIONS and DEFAULT_PAGE_SIZE
  // out of the hook as text. A constant with the right value is not the same as
  // a table that shows that many rows: the slice that applies it is a separate
  // line, and reading both still would not say they agree.
  const rows = Array.from({ length: 300 }, (_, index) => pod(`pod-${String(index).padStart(3, "0")}`));
  const view = mount(table({ rows }));
  try {
    assert.equal(view.rows().length, 200, "the default page is 200 rows of 300");
    assert.match(view.text(".table-footer"), /^Rows 1-200 of 300/);

    const sizes = [...view.first(".table-footer select").querySelectorAll("option")].map((option) => Number(option.value));
    assert.deepEqual(sizes, [50, 100, 200, 500, 1000, 2000]);
    assert.equal(Number(view.first(".table-footer select").value), 200, "2000 is on offer, not in force");

    // Choosing a bigger page shows more of the same rows rather than more pages.
    const select = view.first(".table-footer select");
    React.act(() => {
      Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value").set.call(select, "500");
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    assert.equal(view.rows().length, 300, "a page larger than the list shows all of it");
    assert.match(view.text(".table-footer"), /^Rows 1-300 of 300/);
  } finally {
    view.unmount();
  }
});

test("rows kept through a failed refresh say how old they are, and offer a retry", () => {
  const retries = [];
  const staleSince = new Date(2026, 8, 21, 14, 5).getTime();
  const view = mount(table({ loadError: { message: "connection reset by peer", staleSince }, onRefresh: () => retries.push(1) }));
  try {
    assert.deepEqual(view.rowNames(), ["api-server", "cache", "worker"], "the rows stay readable");
    const notice = view.first(".resource-table-stale");
    assert.ok(notice, "and the table says they are not current");
    // The time is in the viewer's own format: 14:05 here, 02:05 PM on an
    // en-US runner. The assertion builds it the same way.
    const shownAt = new Date(staleSince).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    assert.ok(notice.textContent.includes(`Showing the list from ${shownAt}.`), notice.textContent);
    assert.match(notice.textContent, /connection reset by peer/);
    view.click(notice.querySelector("button"));
    assert.equal(retries.length, 1);
  } finally {
    view.unmount();
  }
});

test("each resource tab keeps its own columns, across a tab switch and a restart", () => {
  const storageKey = "kubedeck.uiState.v1";
  const nodeColumns = [
    { key: "name", label: "Name" },
    { key: "status", label: "Status" },
    { key: "roles", label: "Roles" },
  ];
  const headers = (view) => view.all("thead th button.table-sort-button").map((button) => button.textContent.trim());
  const saved = () => JSON.parse(window.localStorage.getItem(storageKey) || "{}").hiddenColumns ?? {};
  window.localStorage.setItem(storageKey, JSON.stringify({ hiddenColumns: { "tab-pods": ["namespace"], "tab-nodes": ["roles"] } }));

  const view = mount(table({ stateKey: "tab-pods" }));
  try {
    assert.deepEqual(headers(view), ["Name", "Status"]);

    view.update(table({ stateKey: "tab-nodes", columns: nodeColumns, rows: [{ uid: "n1", name: "worker-1", status: "Ready" }] }));
    assert.deepEqual(headers(view), ["Name", "Status"], "the nodes tab opens with what was hidden on it, not with the pods tab's choice");

    // Showing Roles again and switching away at once: the change is not lost to
    // the save that was still waiting.
    view.click(view.first(".table-columns-trigger"));
    const roles = [...window.document.querySelectorAll(".table-columns-options label")].find((label) => label.textContent.includes("Roles"));
    view.toggle(roles.querySelector("input"));
    assert.deepEqual(headers(view), ["Name", "Status", "Roles"]);
    view.update(table({ stateKey: "tab-pods" }));
    assert.deepEqual(headers(view), ["Name", "Status"], "back on pods, the pods tab's own columns");
    assert.deepEqual(saved()["tab-nodes"], [], "what was shown on nodes is written under nodes");
    assert.deepEqual(saved()["tab-pods"], ["namespace"], "and pods kept its own choice");
  } finally {
    view.unmount();
  }
});

test("a node under pressure shows the pressure beside Ready in its Status cell", () => {
  const conditions = [
    { label: "MemoryPressure", reason: "KubeletHasInsufficientMemory", message: "", tone: "warning" },
    { label: "Ready", reason: "KubeletReady", message: "", tone: "success" },
  ];
  const view = mount(
    table({
      columns: [
        { key: "name", label: "Name" },
        { key: "status", label: "Status" },
      ],
      rows: [{ uid: "n1", name: "master-2", status: "Ready", nodeConditions: conditions }],
    }),
  );
  try {
    const words = view.all("tbody .workload-condition").map((item) => [item.textContent, item.className]);
    assert.deepEqual(words, [
      ["MemoryPressure", "workload-condition is-warning"],
      ["Ready", "workload-condition is-success"],
    ]);
    assert.match(view.first("tbody .workload-condition").getAttribute("title"), /KubeletHasInsufficientMemory/);
  } finally {
    view.unmount();
  }
});

test("a filter typed on one resource tab does not empty the next one", () => {
  const view = mount(table({ stateKey: "filter-pods" }));
  try {
    view.type(view.first(".table-filter input"), "api");
    assert.deepEqual(view.rowNames(), ["api-server"]);
    view.update(table({ stateKey: "filter-nodes", columns: [{ key: "name", label: "Name" }], rows: [{ uid: "n1", name: "worker-1" }] }));
    assert.deepEqual(view.rowNames(), ["worker-1"], "the nodes tab is not filtered by what was typed on pods");
    assert.equal(view.first(".table-filter input").value, "");
  } finally {
    view.unmount();
  }
});

test("a table is as wide as its columns until it is told to fill the window, per tab", () => {
  const storageKey = "kubedeck.uiState.v1";
  const view = mount(table({ stateKey: "fill-pods" }));
  try {
    assert.ok(!view.first("table.resource-table").classList.contains("is-fill"), "compact by default, whatever the monitor");
    const trigger = view.first(".table-columns-trigger");
    assert.equal(trigger.getAttribute("data-tooltip"), "Columns");
    view.click(trigger);
    assert.equal(trigger.hasAttribute("data-tooltip"), false, "the tooltip must not cover the open menu");
    const fill = [...window.document.querySelectorAll(".table-columns-layout input")][0];
    view.toggle(fill);
    assert.ok(view.first("table.resource-table").classList.contains("is-fill"));
    view.click(trigger);
    assert.equal(trigger.getAttribute("data-tooltip"), "Columns");

    view.update(table({ stateKey: "fill-nodes" }));
    assert.ok(!view.first("table.resource-table").classList.contains("is-fill"), "another tab keeps its own choice");
    view.update(table({ stateKey: "fill-pods" }));
    assert.ok(view.first("table.resource-table").classList.contains("is-fill"), "and pods remembers its own");
  } finally {
    view.unmount();
  }
  assert.equal(JSON.parse(window.localStorage.getItem(storageKey)).tableFillWidth["fill-pods"], true, "the choice survives a restart");
});

test("fit sets each column to what it holds, and a double-click on a border fits just that column", () => {
  const view = mount(table({ stateKey: "fit-pods" }));
  try {
    // The browser would measure the automatic layout; here each header says how wide it came out.
    const measured = { Name: 210, Namespace: 96, Status: 64 };
    for (const header of view.all("thead th")) {
      const label = header.querySelector(".table-sort-label")?.textContent;
      header.getBoundingClientRect = () => ({ width: measured[label] ?? 0 });
    }
    const colWidths = () =>
      view
        .all("colgroup col")
        .slice(1)
        .filter((col) => !col.classList.contains("filler-col"))
        .map((col) => col.style.width);

    const border = view.all("thead th")[2].querySelector(".column-resizer");
    React.act(() => border.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true })));
    assert.deepEqual(colWidths().slice(0, 2), ["180px", "106px"], "only Namespace changed, to its content and the allowance");

    view.click(view.first(".table-columns-trigger"));
    view.click([...window.document.querySelectorAll(".table-columns-layout button")][0]);
    assert.deepEqual(colWidths(), ["220px", "106px", "74px"]);
  } finally {
    view.unmount();
  }
});

test("a compact table ends in an empty column that takes the rest of the row", () => {
  const view = mount(table({ stateKey: "filler-pods" }));
  try {
    const lastCol = view.all("colgroup col").at(-1);
    assert.ok(lastCol.classList.contains("filler-col"), "the spare width goes to the filler, not to the columns");
    assert.equal(lastCol.style.width, "");
    assert.ok(
      view.all("tbody tr").every((row) => row.lastElementChild.classList.contains("filler-col")),
      "every row reaches the right edge",
    );
    assert.ok(view.first("thead tr").lastElementChild.classList.contains("filler-col"));

    view.click(view.first(".table-columns-trigger"));
    view.toggle([...window.document.querySelectorAll(".table-columns-layout input")][0]);
    assert.ok(!view.first(".filler-col"), "stretched, the columns share the width and there is no filler");
  } finally {
    view.unmount();
  }
});

test("a Pod delta skips unchanged cells and a replacement UID loses the old selection", () => {
  const { loadTypeScript } = require("./helpers/renderer.cjs");
  const { applyTableParts } = loadTypeScript("../shared/tableRows.ts");
  let reads = 0;
  const unchanged = {
    ...DEFAULT_ROWS[1],
    get phase() {
      reads++;
      return "Running";
    },
  };
  const rows = [DEFAULT_ROWS[0], unchanged, DEFAULT_ROWS[2]];
  const props = { stateKey: "delta", rows, selectedRow: rows[0] };
  const view = mount(table(props));
  try {
    view.toggle(view.first("tbody .select-col input"));
    const before = reads;
    const base = { items: rows, scope: "all", revision: "1" };
    const delta = { scope: "all", baseRevision: "1", revision: "2", rawCount: 2, parts: [{ ...rows[0], phase: "Pending" }, [1, 1]] };
    view.update(table({ ...props, rows: applyTableParts(base, delta) }));
    assert.equal(reads, before);
    assert.deepEqual(view.rowNames(), ["api-server", "worker"]);
    assert.deepEqual(view.checkedRowNames(), ["api-server"]);
    assert.match(view.rows()[0].textContent, /Pending/);
    assert.ok(view.rows()[0].classList.contains("selected"));
    delta.parts[0].uid = "new";
    view.update(table({ ...props, rows: applyTableParts(base, delta) }));
    assert.deepEqual(view.checkedRowNames(), []);
    assert.ok(!view.rows()[0].classList.contains("selected"));
  } finally {
    view.unmount();
  }
});

test("Pod updates keep the scroll container and reapply active filters, sort and counts", () => {
  const { loadTypeScript } = require("./helpers/renderer.cjs");
  const { applyTableParts } = loadTypeScript("../shared/tableRows.ts");
  const base = { items: DEFAULT_ROWS, scope: "shop", revision: "one" };
  const props = { stateKey: "delta-filter" };
  const view = mount(table(props));
  try {
    const scroll = view.first(".table-scroll");
    scroll.scrollTop = 42;
    const changed = applyTableParts(base, { scope: "shop", baseRevision: "one", revision: "two", rawCount: 3, parts: [[0, 1], { ...DEFAULT_ROWS[1], phase: "Pending" }, [2, 1]] });
    view.update(table({ ...props, rows: changed }));
    assert.equal(view.first(".table-scroll"), scroll);
    assert.equal(scroll.scrollTop, 42);
    view.click(view.all("thead th button.table-sort-button").find((button) => button.textContent.includes("Name")));
    view.type(view.first(".table-filter input"), "pending");
    assert.deepEqual(view.rowNames(), ["worker", "cache"]);
    view.update(table({ ...props, rows: DEFAULT_ROWS }));
    assert.deepEqual(view.rowNames(), ["cache"]);
    assert.match(view.text(".table-footer > span"), /^Rows 1-1 of 1 · total: 3/);
  } finally {
    view.unmount();
  }
});

test("disk metrics clear a stale reading on failure, including cached failures, and recover on retry", async (t) => {
  const { useNodeDiskUsage } = loadComponent("hooks/useNodeDiskUsage.ts");
  const { NodeResourceUsage } = loadComponent("components/resourceTable/UsageCells.tsx");
  const { diskUsagePercent } = loadComponent("components/ResourceSummary.tsx");
  const original = { uid: "worker-id", name: "worker", diskUsagePercent: 91, diskUsage: "91 GiB", diskUsageRaw: 91, diskAvailable: "9 GiB", diskObservedCapacityRaw: 100 };
  let row = original,
    load,
    finish,
    calls = 0;
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const api = {
    resourceMetrics: async () => {
      if (++calls === 1) throw new Error("unavailable");
      return { diskUsagePercent: 52, diskUsage: "52 GiB", diskUsageRaw: 52, diskObservedCapacityRaw: 100 };
    },
  };
  function Harness() {
    load = useNodeDiskUsage({
      api,
      activeCluster: { id: "cluster" },
      resourceTab: "nodes",
      setRows: (next) => {
        row = next({ nodes: [row] }).nodes[0];
        if (!row.diskLoading) finish();
      },
    }).loadVisibleNodeDisk;
    return React.createElement(NodeResourceUsage, { row });
  }
  const view = mount(React.createElement(Harness));
  t.after(() => view.unmount());
  const refresh = async () => {
    await new Promise((resolve) => {
      finish = resolve;
      load([row]);
    });
    view.update(React.createElement(Harness));
  };
  assert.match(view.text(".node-resource-usage"), /91%/);
  await refresh();
  assert.equal(row.diskMetricsUnavailable, true);
  assert.equal(diskUsagePercent(row), null);
  assert.equal(row.diskAvailable, undefined);
  assert.match(view.text(".node-resource-usage"), /DiskN\/A/);
  assert.doesNotMatch(view.container.innerHTML, /91 GiB/);
  row = original;
  await refresh();
  assert.equal(calls, 1);
  assert.equal(diskUsagePercent(row), null);
  now += 31000;
  await refresh();
  assert.equal(calls, 2);
  assert.equal(row.diskMetricsUnavailable, false);
  assert.equal(diskUsagePercent(row), 52);
  assert.match(view.text(".node-resource-usage"), /Disk52%/);
});

test("the namespace pill distinguishes literal all from wildcard", () => {
  const seen = [];
  const view = mount(table({ rows: [pod("p", "all")], onNamespaceClick: (x) => seen.push(x) }));
  try {
    view.click(view.first("tbody tr .namespace-pill"));
    assert.deepEqual(seen, ["=all"]);
  } finally {
    view.unmount();
  }
});

test("applying a Pod view replaces pending preferences, preserves the filter and isolates selection", () => {
  const { useResourceTableState } = loadComponent("hooks/useResourceTableState.ts");
  const key = "kubedeck.uiState.v1";
  const previous = window.localStorage.getItem(key);
  window.localStorage.setItem(key, JSON.stringify({ hiddenColumns: { deployments: ["namespace"] } }));
  const rows = Array.from({ length: 205 }, (_, i) => pod("api-" + i));
  let model;
  function Probe({ resource, scope }) {
    model = useResourceTableState(rows, COLUMNS, resource, scope);
    return null;
  }
  const render = (resource, scope) => React.createElement(Probe, { resource, scope });
  const view = mount(render("pods", "first"));
  try {
    React.act(() => {
      model.setQuery("api");
      model.setSelected(new Set([rows[0].uid]));
    });
    React.act(() => model.setPageIndex(1));
    assert.equal(model.safePageIndex, 1);
    const target = { columnOrder: ["phase", "name"], hiddenColumns: ["namespace"], columnWidths: { name: 234 }, fillWidth: true, sortKey: "phase", sortDirection: -1 };
    React.act(() => model.tableViews.apply(target));
    assert.equal(model.query, "api");
    assert.equal(model.safePageIndex, 0);
    assert.equal(model.selected.size, 0);
    assert.equal(model.sortKey, "phase");
    assert.equal(model.sortDirection, -1);
    assert.equal(model.fillWidth, true);
    assert.equal(model.columnWidths.name, 234);
    assert.deepEqual(
      model.visibleColumns.map((col) => col.key),
      ["phase", "name"],
    );
    React.act(() => model.setSelected(new Set([rows[0].uid])));
    view.update(render("pods", "second"));
    assert.equal(model.selected.size, 0);
    React.act(() => model.setSelected(new Set([rows[0].uid])));
    view.update(render("deployments", "second"));
    assert.equal(model.selected.size, 0);
    assert.equal(model.tableViews.restore, null);
    const saved = JSON.parse(window.localStorage.getItem(key));
    assert.deepEqual(saved.columnOrders.pods, ["phase", "name", "namespace"]);
    assert.deepEqual(saved.hiddenColumns.deployments, ["namespace"]);
    React.act(() => model.tableViews.apply({ ...target, hiddenColumns: [] }));
    view.update(render("pods", "second"));
    React.act(() => model.tableViews.restore());
    assert.deepEqual(model.hiddenColumns, []);
    assert.equal(model.sortKey, "name");
    assert.equal(model.fillWidth, false);
    view.update(render("deployments", "second"));
    React.act(() => model.tableViews.restore());
    assert.deepEqual(model.hiddenColumns, ["namespace"]);
    view.update(render("events", "second"));
    assert.equal(model.tableViews, null);
  } finally {
    view.unmount();
    if (previous === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, previous);
  }
});

for (const language of ["en", "ru"]) {
  test(`Pod table views support save, rename, restart, apply, restore and delete in ${language}`, () => {
    const labels = require(`../src/renderer/locales/${language}.json`);
    const t = (key) => labels[key];
    const storageKey = "kubedeck.uiState.v1";
    const previous = window.localStorage.getItem(storageKey);
    window.localStorage.removeItem(storageKey);
    const oldWidth = window.innerWidth;
    window.innerWidth = 340;
    let refreshes = 0;
    const render = (locked = false) =>
      table({
        stateKey: "pods",
        viewOptions: { t, locked },
        onRefresh: () => {
          refreshes++;
        },
      });
    let view = mount(render());
    const menu = (selector) => window.document.querySelector(".table-columns-popover " + selector);
    const open = () => view.click(view.first(".table-columns-trigger"));
    const edit = (name) => {
      view.type(menu(".table-views input"), name);
      view.click(menu(".table-views button[type=submit]"));
    };
    const close = () => React.act(() => window.document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    const columns = () => view.all("thead th button.table-sort-button").map((button) => button.textContent.trim());
    try {
      open();
      assert.equal(menu(".table-views strong").textContent, t("tableViews.title"));
      view.click(menu(".table-views > button"));
      assert.equal(window.document.activeElement, menu(".table-views input"));
      edit("  ");
      assert.equal(menu("[role=alert]").textContent, t("tableViews.empty"));
      edit("Original");
      view.click(menu(".table-view-row button:nth-child(2)"));
      edit("Full");
      view.click(menu(".table-views > button"));
      edit(" Full ");
      assert.equal(menu("[role=alert]").textContent, t("tableViews.duplicate"));
      close();
      assert.equal(menu(".table-views"), null);
      assert.equal(window.document.activeElement, view.first(".table-columns-trigger"));
      view.unmount();
      view = mount(render());
      open();
      const namespace = [...window.document.querySelectorAll(".table-columns-options label")].find((label) => label.textContent.includes("Namespace"));
      view.click(namespace.querySelector("input"));
      assert.deepEqual(columns(), ["Name", "Status"]);
      view.click(menu(".table-views > button"));
      edit("Short");
      view.unmount();
      view = mount(render());
      open();
      assert.equal(window.document.querySelectorAll(".table-view-row").length, 2);
      view.update(render(true));
      assert.equal(menu(".table-view-row button").disabled, true);
      view.update(render());
      view.click(menu(".table-view-row button"));
      assert.deepEqual(columns(), ["Name", "Namespace", "Status"]);
      assert.equal(window.document.activeElement, view.first(".table-columns-trigger"));
      open();
      view.click(menu(".table-views > button:last-child"));
      assert.deepEqual(columns(), ["Name", "Status"]);
      open();
      view.click(menu(".table-view-row button:nth-child(3)"));
      view.click(menu(".table-views button[type=submit]"));
      assert.equal(menu(".table-view-row button").textContent, "Short");
      assert.equal(refreshes, 0);
    } finally {
      view.unmount();
      window.innerWidth = oldWidth;
      if (previous === null) window.localStorage.removeItem(storageKey);
      else window.localStorage.setItem(storageKey, previous);
    }
  });
}

const viewCases = [
  ["deployments", "available", "updated"],
  ["statefulsets", "status", "kind"],
  ["daemonsets", "name", "type"],
  ["nodes", "status", "roles"],
  ["services", "type", "clusterIp"],
];

test("Service views preserve long port lists, empty ExternalName fields and namespace isolation", (t) => {
  const key = "kubedeck.uiState.v1";
  const previous = window.localStorage.getItem(key);
  const columns = loadComponent("utils/resourceTableColumns.ts").buildResourceTableColumns((key) => key).services;
  const ports = Array.from({ length: 20 }, (_, i) => `${8000 + i}/TCP`).join(", ");
  const rows = [
    { uid: "1", name: "internal", namespace: "shop", type: "ClusterIP", clusterIp: "10.0.0.10", ports },
    { uid: "2", name: "external", namespace: "shop", type: "ExternalName", clusterIp: "", ports: "" },
  ];
  const network = { name: "Network", columnOrder: ["name", "type", "clusterIp", "ports"], hiddenColumns: ["createdAt"], columnWidths: {}, sortKey: "clusterIp", sortDirection: -1, fillWidth: false };
  window.localStorage.setItem(key, JSON.stringify({ tableViews: { services: [network] } }));
  const render = (namespace, stateKey = "services") =>
    table({ stateKey, columns, rows, selectionScope: "cluster:" + namespace, viewOptions: { t: (key) => key, locked: false }, onRefresh: () => assert.fail("unexpected refresh") });
  const view = mount(render("shop"));
  t.after(() => {
    view.unmount();
    if (previous === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, previous);
  });
  const open = () => view.click(view.first(".table-columns-trigger"));
  open();
  view.click(window.document.querySelector(".table-view-row button"));
  assert.deepEqual(view.rowNames(), ["internal", "external"]);
  assert.ok(view.rows()[0].textContent.includes(ports));
  assert.ok(view.rows()[1].textContent.includes("ExternalName"));
  assert.doesNotMatch(view.rows()[1].textContent, /undefined|null|10\.0\.0\.10|TCP/);
  view.toggle(view.first("tbody .select-col input"));
  assert.deepEqual(view.checkedRowNames(), ["internal"]);
  view.update(render("all"));
  assert.deepEqual(view.checkedRowNames(), []);
  view.update(render("all", "port-forwards"));
  open();
  assert.equal(window.document.querySelector(".table-views"), null);
});
for (const [resource, sortKey, hidden] of viewCases) {
  for (const language of ["en", "ru"]) {
    test(`${resource} views restore columns and sort in ${language} and close on navigation`, () => {
      const dict = require(`../src/renderer/locales/${language}.json`);
      const t = (key) => dict[key] ?? key;
      const all = loadComponent("utils/resourceTableColumns.ts").buildResourceTableColumns(t);
      const columns = all[resource] ?? loadComponent("utils/resourceTableColumns.ts").buildDefaultResourceColumns(t);
      const key = "kubedeck.uiState.v1";
      const before = window.localStorage.getItem(key);
      const layout = { name: "Compact", columnOrder: [sortKey, "name"], hiddenColumns: [hidden], columnWidths: { name: 220 }, fillWidth: false, sortKey, sortDirection: -1 };
      window.localStorage.setItem(key, JSON.stringify({ tableViews: { [resource]: [layout] } }));
      let refreshes = 0;
      const render = (stateKey) =>
        table({
          stateKey,
          columns: stateKey === resource ? columns : all.pods,
          viewOptions: { t, locked: false },
          onRefresh: () => {
            refreshes++;
          },
        });
      const view = mount(render(resource));
      const open = () => view.click(view.first(".table-columns-trigger"));
      const find = (selector) => window.document.querySelector(".table-columns-popover " + selector);
      try {
        open();
        assert.equal(find(".table-views strong").textContent, t("tableViews.title"));
        view.click(find(".table-view-row button"));
        const sorted = view.first('thead th[aria-sort="descending"]');
        assert.equal(sorted.querySelector(".table-sort-label").textContent, columns.find((c) => c.key === sortKey).label);
        assert.equal(
          view.all(".table-sort-label").some((el) => el.textContent === columns.find((c) => c.key === hidden).label),
          false,
        );
        open();
        view.click(find(".table-views > button"));
        view.type(find(".table-views input"), "unfinished");
        view.update(render("pods"));
        assert.equal(find(".table-views"), null);
        open();
        assert.equal(find(".table-view-row"), null);
        assert.equal(find(".table-views input"), null);
        assert.equal(refreshes, 0);
      } finally {
        view.unmount();
        if (before === null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, before);
      }
    });
  }
}

test("applying a saved Usage layout twice reuses the visible Nodes disk sample", async (t) => {
  const { useNodeDiskUsage } = loadComponent("hooks/useNodeDiskUsage.ts");
  const columns = loadComponent("utils/resourceTableColumns.ts").buildResourceTableColumns((key) => key).nodes;
  const key = "kubedeck.uiState.v1";
  const previous = window.localStorage.getItem(key);
  const usage = { name: "Usage", columnOrder: ["name", "nodeResources"], hiddenColumns: ["nodeAnnotations"], columnWidths: {}, sortKey: "diskUsagePercent", sortDirection: -1, fillWidth: false };
  window.localStorage.setItem(key, JSON.stringify({ hiddenColumns: { nodes: ["nodeResources"] }, tableViews: { nodes: [usage] } }));
  let calls = 0;
  const api = {
    resourceMetrics: async () => {
      calls++;
      return { diskUsagePercent: 45, diskUsage: "45 GiB", diskUsageRaw: 45, diskObservedCapacityRaw: 100 };
    },
  };
  function Harness() {
    const [rows, setRows] = React.useState({ nodes: [{ name: "worker", uid: "n1" }] });
    const { loadVisibleNodeDisk } = useNodeDiskUsage({ api, activeCluster: { id: "local" }, resourceTab: "nodes", setRows });
    return table({ stateKey: "nodes", columns, rows: rows.nodes, onVisibleNodeRows: loadVisibleNodeDisk, viewOptions: { t: (key) => key, locked: false } });
  }
  const view = mount(React.createElement(Harness));
  t.after(() => {
    view.unmount();
    if (previous === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, previous);
  });
  const choose = (selector) => {
    view.click(view.first(".table-columns-trigger"));
    view.click(window.document.querySelector(".table-views " + selector));
  };
  assert.equal(calls, 0);
  choose(".table-view-row button");
  await React.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 35));
  });
  assert.match(view.text(".node-resource-usage"), /45%/);
  choose("> button:last-child");
  choose(".table-view-row button");
  assert.equal(calls, 1);
});

test("node views warn before dropping the annotation sort and restore it only within the session", (t) => {
  const key = "kubedeck.uiState.v1";
  const previous = window.localStorage.getItem(key);
  window.localStorage.setItem(key, JSON.stringify({ hiddenColumns: { nodes: [] } }));
  const columns = loadComponent("utils/resourceTableColumns.ts").buildResourceTableColumns((key) => key).nodes;
  const rows = [{ uid: "worker", name: "worker", nodeAnnotationItems: [{ key: "private-key", value: "private-value" }] }];
  const render = (locked) => table({ columns, rows, stateKey: "nodes", viewOptions: { locked, t: (key) => key } });
  const view = mount(render(false));
  t.after(() => {
    view.unmount();
    if (previous === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, previous);
  });
  const menu = (selector) => window.document.querySelector(".table-views " + selector);
  const open = () => view.click(view.first(".table-columns-trigger"));
  view.click(view.all(".table-sort-menu button").find((el) => el.textContent.includes("Annotations")));
  view.click(view.first(".table-sort-popover button"));
  open();
  view.click(menu("> button"));
  assert.equal(menu("[role=status]").textContent, "tableViews.annotationSort");
  view.type(menu("input"), "Safe");
  view.click(menu("button[type=submit]"));
  const raw = window.localStorage.getItem(key);
  assert.doesNotMatch(raw, /private-key|private-value/);
  assert.equal(JSON.parse(raw).tableViews.nodes[0].sortKey, "name");
  view.update(render(true));
  assert.equal(menu(".table-view-row button").disabled, true);
  view.update(render(false));
  view.click(menu(".table-view-row button"));
  open();
  view.update(render(true));
  assert.equal(menu("> button:last-child").disabled, true);
  view.update(render(false));
  view.click(menu("> button:last-child"));
  assert.equal(view.first(".table-sort-metric").textContent, "private-key");
});
