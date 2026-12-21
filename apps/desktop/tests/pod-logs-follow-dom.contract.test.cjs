// Following a pod's logs, run by real React against a fake socket.
//
// Reported from a real cluster: with Follow on, the Logs tab flashed between
// the log and "No log lines" every few seconds. Every table refresh handed the
// drawer a new row object for the same pod; the stream was keyed by that
// object, so it was closed and reopened each time, and each open cleared the
// tab before the tail arrived again.
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { JSDOM } = require("jsdom");
const { loadComponent, mount, React, window: domWindow } = require("./helpers/dom.cjs");
const { createTestScheduler } = require("./helpers/renderer.cjs");

const { logSnapshot, logText, emptyLogs } = loadComponent("utils/logHistory.ts");
const { usePodDrawerLogs, LOG_STREAM_RETRY_DELAYS_MS } = loadComponent("hooks/usePodDrawerLogs.ts");
const { LogWorkspace } = loadComponent("components/LogWorkspace.tsx", { "react-dom": require("react-dom") });

class FakeSocket {
  static OPEN = 1;
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.closedByClient = false;
    FakeSocket.instances.push(this);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(message) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  // The server side hanging up.
  drop() {
    this.readyState = 3;
    this.onclose?.();
  }
  // The client side hanging up, as the hook does in its cleanup.
  close() {
    this.readyState = 3;
    this.closedByClient = true;
  }
}

function pod(extra = {}) {
  return { uid: "uid-api", name: "api", namespace: "default", containers: ["app"], ...extra };
}

function harness({ row = pod(), podLogs = async () => "one-shot tail", initialContent = "" } = {}) {
  const clock = createTestScheduler();
  const saved = { setTimeout: domWindow.setTimeout, clearTimeout: domWindow.clearTimeout, WebSocket: globalThis.WebSocket };
  domWindow.setTimeout = clock.scheduler.setTimeout;
  domWindow.clearTimeout = clock.scheduler.clearTimeout;
  globalThis.WebSocket = FakeSocket;
  FakeSocket.instances = [];

  let content = logSnapshot(initialContent);
  const contents = [];
  const setContent = (next) => {
    content = typeof next === "function" ? next(content) : next;
    contents.push(logText(content));
  };
  // Stable, as the drawer's useState setters are.
  let streamError;
  const setError = (error) => {
    streamError = error;
  };
  const api = {
    podLogs,
    podLogsStreamUrl: (clusterId, namespace, name) => `ws://gateway/${clusterId}/${namespace}/${name}`,
    parsePodLogsStreamMessage: (raw) => JSON.parse(raw),
  };
  let logs;
  function Probe({ row, clusterId = "cluster-a", connected = true }) {
    logs = usePodDrawerLogs({ api, connected, clusterId, pod: row, resource: "pods", tab: "logs", currentObjectKey: "pods/default/api", isDeploymentResource: false, setContent, setError });
    return null;
  }
  const view = mount(React.createElement(Probe, { row }));
  return {
    get content() {
      return logText(content);
    },
    contents,
    get streamError() {
      return streamError;
    },
    get downloadError() {
      return logs.downloadError;
    },
    download() {
      return React.act(async () => logs.downloadFullLogs(() => {}));
    },
    get socket() {
      return FakeSocket.instances.at(-1);
    },
    sockets: FakeSocket.instances,
    follow() {
      React.act(() => logs.setLogsFollow(true));
    },
    timestamps(enabled) {
      React.act(() => logs.setLogsTimestamps(enabled));
    },
    get following() {
      return logs.logsFollow;
    },
    rerender(row, clusterId, connected = true) {
      view.update(React.createElement(Probe, { row, clusterId, connected }));
    },
    act(callback) {
      React.act(callback);
    },
    advance(ms) {
      React.act(() => clock.advance(ms));
    },
    close() {
      view.unmount();
      domWindow.setTimeout = saved.setTimeout;
      domWindow.clearTimeout = saved.clearTimeout;
      globalThis.WebSocket = saved.WebSocket;
    },
  };
}

test("a full log download cannot hide a failed Follow stream", async (t) => {
  let fail = true;
  const h = harness({
    podLogs: async (_cluster, _namespace, _name, options) => {
      if (options.all && fail) throw new Error("export failed");
      return "log";
    },
  });
  t.after(() => h.close());
  h.follow();
  h.act(() => h.socket.open());
  h.act(() => h.socket.receive({ type: "error", message: "stream unavailable" }));
  assert.equal(h.streamError.message, "stream unavailable");
  await h.download();
  assert.equal(h.streamError?.message, "stream unavailable");
  assert.equal(h.downloadError.message, "export failed");
  fail = false;
  await h.download();
  assert.equal(h.streamError?.message, "stream unavailable");
  assert.equal(h.downloadError, null);
});

test("a table refresh does not restart the stream the tab is following", () => {
  const h = harness();
  try {
    h.follow();
    assert.equal(h.sockets.length, 1);
    h.act(() => h.socket.open());
    h.act(() => h.socket.receive({ type: "lines", lines: ["line 1", "line 2"] }));
    h.advance(100);
    assert.equal(h.content, "line 1\nline 2");

    // The list reloads: same pod, new object, a changed status among its fields.
    h.rerender(pod({ status: "Running", restarts: 0 }));
    h.rerender(pod({ status: "Running", restarts: 0 }));
    assert.equal(h.sockets.length, 1, "no new stream for the same pod");
    assert.equal(h.sockets[0].closedByClient, false, "and the running one is left alone");
    assert.equal(h.content, "line 1\nline 2");
  } finally {
    h.close();
  }
});

test("offline log controls cannot erase the last readable snapshot", async (t) => {
  const element = document.createElement("div");
  const target = { id: "api-logs", clusterId: "a", resource: "pods", namespace: "default", row: pod({ containers: ["app", "sidecar"] }) };
  const api = { podLogs: async () => "last readable line" };
  const workspace = (connectedClusterIds) => React.createElement(LogWorkspace, { api, clusters: [{ id: "a" }], t: (key) => key, dock: { element, target }, connectedClusterIds });
  const view = mount(workspace(["a"]));
  t.after(() => view.unmount());
  await React.act(async () => {});
  const previous = [...element.querySelectorAll("label")].find((label) => label.textContent === "logs.previous").querySelector("input");
  const output = element.querySelector(".logs-output");
  assert.match(output.textContent, /last readable line/);
  view.update(workspace([]));
  React.act(() => previous.click());
  assert.match(output.textContent, /last readable line/);
  assert.ok(previous.disabled);
  assert.ok(element.querySelector(".logs-toolbar select").disabled);
  assert.ok(!element.querySelector('[aria-label="logs.copy"]').disabled);
  view.update(workspace(["a"]));
  assert.ok(!previous.disabled);
});

test("the same log viewer and Follow socket move out, survive navigation, and return", async () => {
  const clock = createTestScheduler();
  const saved = { WebSocket: globalThis.WebSocket, open: domWindow.open, setTimeout: domWindow.setTimeout, clearTimeout: domWindow.clearTimeout };
  const popup = new JSDOM("<!doctype html><html><body></body></html>");
  const styles = document.createElement("style");
  styles.textContent = readFileSync(join(__dirname, "../src/renderer/styles/drawer-controls.css"), "utf8");
  document.head.appendChild(styles);
  const element = document.createElement("div");
  document.body.appendChild(element);
  const clusters = [{ id: "cluster-a", displayName: "prod" }];
  const target = { id: "api-logs", clusterId: "cluster-a", clusterName: "prod", section: "workloads", resource: "pods", namespace: "default", row: pod() };
  const dock = { element, target };
  const actions = [];
  let pendingReturn;
  let nativeClose;
  let windowName;
  const api = {
    podLogs: async () => "starting",
    podLogsStreamUrl: () => "ws://gateway/pod",
    parsePodLogsStreamMessage: JSON.parse,
  };
  const onOpenResource = (requested, _signal, onOpened) => {
    assert.equal(requested.id, target.id);
    pendingReturn = onOpened;
  };
  const workspace = (dock, names = clusters) => React.createElement(LogWorkspace, { api, clusters: names, t: (key) => key, dock, onOpenResource });
  domWindow.setTimeout = clock.scheduler.setTimeout;
  domWindow.clearTimeout = clock.scheduler.clearTimeout;
  globalThis.WebSocket = FakeSocket;
  FakeSocket.instances = [];
  domWindow.open = (_url, name) => {
    windowName = name;
    return popup.window;
  };
  domWindow.kubedeck = {
    detachedWindowAction: (_name, action) => actions.push(action),
    onReturnDetachedWindow: (callback) => {
      nativeClose = callback;
      return () => {
        nativeClose = null;
      };
    },
  };
  const view = mount(workspace(dock));
  try {
    await React.act(async () => {});
    const viewer = element.querySelector(".logs-viewer");
    const output = element.querySelector(".logs-output");
    const follow = [...element.querySelectorAll("label")].find((label) => label.textContent === "logs.follow");
    view.toggle(follow.querySelector("input"));
    const socket = FakeSocket.instances[0];
    React.act(() => {
      socket.open();
      socket.receive({ type: "lines", lines: ["match one", "context line", "match two"] });
      clock.advance(60);
    });
    view.type(element.querySelector(".logs-search input"), "match");
    view.toggle([...viewer.querySelectorAll("label")].find((label) => label.textContent === "logs.matchesOnly").querySelector("input"));
    view.click(element.querySelector('[aria-label="logs.nextMatch"]'));
    output.scrollTop = 24;
    output.scrollLeft = 8;
    view.click(element.querySelector('[aria-label="logs.detach"]'));

    assert.ok(popup.window.document.querySelector(".logs-viewer") === viewer);
    assert.equal(popup.window.getComputedStyle(viewer.querySelector(".async-action-labels")).display, "none", "Refresh stays icon-only when detached");
    assert.equal(output.scrollTop, 24);
    assert.equal(output.scrollLeft, 8);
    assert.equal(viewer.querySelector(".match-counter").textContent, "1/2");
    assert.equal(viewer.querySelector(".logs-search input").value, "match");
    view.click(element.querySelector("button"));
    assert.deepEqual(actions, ["focus"]);

    view.update(workspace(null, [{ id: "cluster-a", displayName: "renamed" }]));
    assert.match(popup.window.document.title, /renamed/);
    assert.match(popup.window.document.querySelector("strong").textContent, /renamed/);
    assert.ok(popup.window.document.querySelector(".logs-viewer") === viewer);
    assert.equal(FakeSocket.instances.length, 1);
    assert.equal(socket.closedByClient, false);
    React.act(() => {
      socket.receive({ type: "lines", lines: ["match three"] });
      clock.advance(60);
    });
    assert.match(output.textContent, /match three/);
    assert.doesNotMatch(output.textContent, /context line/);
    view.toggle([...viewer.querySelectorAll("label")].find((label) => label.textContent === "logs.matchesOnly").querySelector("input"));
    assert.match(output.textContent, /context line/);
    React.act(() => nativeClose(windowName));
    assert.deepEqual(actions, ["focus", "focusMain"]);
    assert.ok(popup.window.document.querySelector(".logs-viewer") === viewer);
    React.act(() => pendingReturn(true));
    view.update(workspace(dock));
    assert.ok(element.querySelector(".logs-viewer") === viewer);
    assert.equal(socket.closedByClient, false);
    assert.equal(FakeSocket.instances.length, 1);
    assert.deepEqual(actions, ["focus", "focusMain", "close"]);

    React.act(() => socket.drop());
    assert.match(viewer.textContent, /logs\.reconnecting/);
    assert.doesNotMatch(viewer.textContent, /logs\.followHint/);
    assert.match(output.textContent, /match three/);
    React.act(() => clock.advance(LOG_STREAM_RETRY_DELAYS_MS[0]));
    assert.match(viewer.textContent, /logs\.reconnecting/);
    React.act(() => FakeSocket.instances.at(-1).open());
    assert.doesNotMatch(viewer.textContent, /logs\.reconnecting/);
    assert.match(viewer.textContent, /logs\.followHint/);
  } finally {
    view.unmount();
    styles.remove();
    element.remove();
    popup.window.close();
    domWindow.open = saved.open;
    domWindow.setTimeout = saved.setTimeout;
    domWindow.clearTimeout = saved.clearTimeout;
    globalThis.WebSocket = saved.WebSocket;
    delete domWindow.kubedeck;
  }
});

test("switching timestamps in Follow clears the old format even when the new stream stays silent", () => {
  const h = harness();
  try {
    h.follow();
    h.act(() => h.socket.open());
    h.act(() => h.socket.receive({ type: "lines", lines: ["plain line"] }));
    h.advance(100);
    assert.equal(h.content, "plain line");
    h.timestamps(true);
    assert.equal(h.sockets.length, 2);
    h.act(() => h.socket.open());
    h.advance(100);
    assert.equal(h.content, "");
  } finally {
    h.close();
  }
});

test("a reconnect keeps the lines on screen until the new tail replaces them", () => {
  const h = harness();
  try {
    h.follow();
    h.act(() => h.socket.open());
    h.act(() => h.socket.receive({ type: "lines", lines: ["old 1", "old 2"] }));
    h.advance(100);

    h.act(() => h.socket.drop());
    h.advance(LOG_STREAM_RETRY_DELAYS_MS[0]);
    assert.equal(h.sockets.length, 2, "a dropped stream is retried");
    h.act(() => h.socket.open());
    assert.ok(!h.contents.includes(""), "the tab is never blanked on the way");
    assert.equal(h.content, "old 1\nold 2");

    h.act(() => h.socket.receive({ type: "lines", lines: ["old 2", "new 3"] }));
    h.advance(100);
    assert.equal(h.content, "old 2\nnew 3", "the new stream's tail replaces the old lines, not appended to them");
  } finally {
    h.close();
  }
});

test("a successful empty stream replaces the previous tail, a failed one preserves it", () => {
  const h = harness({ initialContent: "previous tail" });
  try {
    h.follow();
    h.act(() => h.socket.open());
    h.act(() => h.socket.receive({ type: "ended", exitCode: 1 }));
    h.act(() => h.socket.drop());
    assert.equal(h.content, "previous tail");
    h.advance(LOG_STREAM_RETRY_DELAYS_MS[1]);
    h.act(() => h.socket.open());
    assert.equal(h.content, "previous tail");
    h.act(() => h.socket.receive({ type: "ended", exitCode: 0 }));
    assert.equal(h.content, "");
  } finally {
    h.close();
  }
});

test("a finished stream stays finished, a failing one is retried further apart", () => {
  let reads = 0;
  const h = harness({ podLogs: async () => String(++reads) });
  try {
    h.follow();
    h.act(() => h.socket.open());
    h.act(() => h.socket.receive({ type: "ended", exitCode: 1 }));
    h.act(() => h.socket.drop());
    h.advance(LOG_STREAM_RETRY_DELAYS_MS[1] - 1);
    assert.equal(h.sockets.length, 1, "after a failure the wait is longer than the first retry");
    h.advance(1);
    assert.equal(h.sockets.length, 2);

    // The container stopped: kubectl exits 0 and would do so again at once.
    h.act(() => h.socket.open());
    h.act(() => h.socket.receive({ type: "lines", lines: ["final line"] }));
    h.act(() => h.socket.receive({ type: "ended", exitCode: 0 }));
    h.act(() => h.socket.drop());
    h.advance(Math.max(...LOG_STREAM_RETRY_DELAYS_MS) * 2);
    assert.equal(h.sockets.length, 2, "no reconnect loop after the stream reached its end");
    assert.equal(h.following, false, "Follow must not report a finished stream as live");
    assert.equal(h.content, "final line");
    assert.equal(reads, 1, "finishing must not request another snapshot");
    h.follow();
    assert.equal(h.sockets.length, 3, "one click starts a fresh stream");
  } finally {
    h.close();
  }
});

async function settle() {
  await React.act(async () => {
    await new Promise((resolve) => setImmediate(resolve));
  });
}

test("a pod stuck initializing shows the log of its failing init container", async () => {
  const requests = [];
  const initializing = {
    initContainers: ["migrate"],
    initContainerStates: [{ name: "migrate", init: true, completed: false, state: "waiting", reason: "CrashLoopBackOff" }],
    containerStates: [{ name: "app", state: "waiting", reason: "PodInitializing" }],
  };
  const h = harness({
    row: pod(initializing),
    podLogs: async (_cluster, _namespace, _name, options) => {
      requests.push(options.container);
      return `log of ${options.container}`;
    },
  });
  try {
    await settle();
    assert.deepEqual(requests, ["migrate"]);
    assert.equal(h.content, "log of migrate");

    // The init step passes and the pod starts: the tab moves on with it.
    h.rerender(
      pod({
        initContainers: ["migrate"],
        initContainerStates: [{ name: "migrate", init: true, completed: true, state: "terminated" }],
        containerStates: [{ name: "app", state: "running", ready: true }],
      }),
    );
    await settle();
    assert.deepEqual(requests, ["migrate", "app"]);
    assert.equal(h.content, "log of app");
  } finally {
    h.close();
  }
});

// Reported from a real cluster: the logs request failed and the tab went on
// showing the Describe text it shares its content with, counted as log lines.
test("a failed logs request leaves no other text standing in for the log", async () => {
  const h = harness({
    initialContent: "Name: api\nNamespace: default",
    podLogs: async () => {
      throw new Error("kubectl command failed");
    },
  });
  try {
    await settle();
    assert.equal(h.content, "");
  } finally {
    h.close();
  }
});

test("switching containers cancels the old full log export and allows a new export immediately", async (t) => {
  const pending = [];
  const saved = [];
  const api = {
    podLogs: async (_cluster, _namespace, _name, options, signal) => (options.all ? new Promise((resolve) => pending.push({ signal, resolve, container: options.container })) : "tail"),
  };
  const row = pod({ containers: ["app", "sidecar"] });
  const setError = () => {};
  let logs;
  function Probe() {
    const [, setContent] = React.useState(emptyLogs);
    logs = usePodDrawerLogs({ api, clusterId: "a", pod: row, resource: "pods", tab: "logs", currentObjectKey: "api", isDeploymentResource: false, setContent, setError });
    return null;
  }
  const view = mount(React.createElement(Probe));
  t.after(() => view.unmount());
  await settle();
  const save = (_name, text) => saved.push(text);
  React.act(() => {
    void logs.downloadFullLogs(save);
  });
  await React.act(async () => logs.setLogsContainer("sidecar"));
  assert.equal(pending[0].signal.aborted, true);
  assert.equal(logs.logsDownloadLoading, false);
  React.act(() => {
    void logs.downloadFullLogs(save);
  });
  assert.equal(pending[1].container, "sidecar");
  await React.act(async () => pending[0].resolve("app logs"));
  assert.equal(logs.logsDownloadLoading, true);
  await React.act(async () => pending[1].resolve("sidecar logs"));
  assert.deepEqual(saved, ["sidecar logs"]);
});

for (const deployment of [false, true]) {
  test((deployment ? "Deployment" : "Pod") + " downloads all logs without replacing the active tail", async () => {
    const requests = [],
      saved = [];
    const request = async (_cluster, _namespace, _name, options) => {
      requests.push(options);
      return options.all ? "first\nlast" : "last";
    };
    const api = deployment ? { deploymentLogTargets: async () => ({ pods: [{ name: "api-1" }], containers: ["app"] }), deploymentLogs: request } : { podLogs: request };
    const resource = deployment ? "deployments" : "pods";
    const row = pod();
    const setError = (error) => assert.equal(error, null);
    let logs, content;
    function Probe() {
      const [text, setContent] = React.useState(emptyLogs);
      content = logText(text);
      logs = usePodDrawerLogs({ api, clusterId: "cluster-a", pod: row, resource, tab: "logs", currentObjectKey: resource + "/default/api", isDeploymentResource: deployment, setContent, setError });
      return null;
    }
    const view = mount(React.createElement(Probe));
    try {
      await settle();
      if (deployment) {
        React.act(() => logs.setLogsPodFilter("api-1"));
        await settle();
      }
      assert.equal(content, "last");
      assert.equal(requests.at(-1).tail, 500);
      await React.act(async () => {
        await logs.downloadFullLogs((name, text) => saved.push([name, text]));
      });
      assert.equal(requests.at(-1).all, true);
      assert.equal(requests.at(-1).tail, undefined);
      if (deployment) assert.equal(requests.at(-1).pod, "api-1");
      assert.deepEqual(saved, [[deployment ? "api.deployment.full.log" : "api.full.log", "first\nlast"]]);
      assert.equal(content, "last");
    } finally {
      view.unmount();
    }
  });
}

test("Follow appends complete batches, reports dropped lines and cancels pending data on container change", () => {
  const h = harness();
  try {
    h.follow();
    h.act(() => {
      h.socket.open();
      h.socket.receive({ type: "lines", lines: ["first", ""] });
    });
    h.advance(60);
    h.act(() => h.socket.receive({ type: "lines", lines: ["second"], dropped: 3 }));
    h.advance(60);
    assert.equal(h.content, "first\n\n… 3 lines dropped, the stream was ahead of the window …\nsecond");
    const old = h.socket;
    h.act(() => old.receive({ type: "lines", lines: ["obsolete"] }));
    h.rerender(pod({ containers: ["other"] }));
    assert.ok(old.closedByClient);
    assert.equal(h.content, "");
    h.act(() => {
      h.socket.open();
      h.socket.receive({ type: "lines", lines: ["replacement"] });
    });
    h.advance(100);
    assert.equal(h.content, "replacement");
    const previous = h.socket;
    h.rerender(pod({ containers: ["other"] }), "cluster-b");
    assert.ok(previous.closedByClient);
    assert.equal(h.content, "");
    h.act(() => previous.receive({ type: "lines", lines: ["obsolete"] }));
    h.advance(100);
    assert.equal(h.content, "");
    assert.ok(!h.contents.some((text) => text.includes("obsolete")));
  } finally {
    h.close();
  }
});

test("an explicit cluster disconnect stops Follow without requesting a snapshot", () => {
  let reads = 0;
  const h = harness({
    podLogs: async () => {
      reads++;
      return "snapshot";
    },
  });
  try {
    h.follow();
    h.act(() => h.socket.open());
    h.act(() => h.socket.receive({ type: "lines", lines: ["last line"] }));
    h.act(() => h.socket.onclose({ code: 1001, reason: "Cluster disconnected" }));
    h.advance(60000);
    assert.equal(h.following, false);
    assert.equal(h.content, "last line");
    assert.equal(h.sockets.length, 1);
    assert.equal(reads, 1);
    h.follow();
    assert.equal(h.sockets.length, 2);
  } finally {
    h.close();
  }
});

test("disconnecting before the stream closes preserves the last buffered lines", () => {
  const h = harness();
  try {
    h.follow();
    h.act(() => h.socket.open());
    h.act(() => h.socket.receive({ type: "lines", lines: ["last line"] }));
    h.rerender(pod(), "cluster-a", false);
    h.advance(100);
    assert.equal(h.content, "last line");
    assert.equal(h.following, false);
  } finally {
    h.close();
  }
});

test("disconnecting while switching pods discards the previous pod's buffered lines", () => {
  const h = harness();
  try {
    h.follow();
    h.act(() => h.socket.open());
    h.act(() => h.socket.receive({ type: "lines", lines: ["old pod"] }));
    h.rerender(pod({ uid: "replacement" }), "cluster-a", false);
    h.advance(100);
    assert.equal(h.content, "");
  } finally {
    h.close();
  }
});

test("disconnecting during a retry cancels the timer until the user resumes", () => {
  const h = harness();
  try {
    h.follow();
    h.act(() => h.socket.drop());
    h.rerender(pod(), "cluster-a", false);
    h.advance(60000);
    h.rerender(pod(), "cluster-a", true);
    h.advance(60000);
    assert.equal(h.sockets.length, 1);
    assert.equal(h.following, false);
    h.follow();
    assert.equal(h.sockets.length, 2);
  } finally {
    h.close();
  }
});

test("transport failures back off to 30 seconds and real log output resets the delay", () => {
  const h = harness();
  try {
    h.follow();
    for (const wait of [1000, 2000, 5000, 10000, 30000, 30000]) {
      const count = h.sockets.length;
      h.act(() => h.socket.open());
      h.act(() => h.socket.drop());
      h.advance(wait - 1);
      assert.equal(h.sockets.length, count);
      h.advance(1);
      assert.equal(h.sockets.length, count + 1);
    }
    h.act(() => h.socket.open());
    h.act(() => h.socket.receive({ type: "lines", lines: ["ok"] }));
    h.act(() => h.socket.drop());
    const count = h.sockets.length;
    h.advance(1000);
    assert.equal(h.sockets.length, count + 1);
  } finally {
    h.close();
  }
});
test("Deployment follow serializes reads and ignores late results after stop", async (t) => {
  const clock = createTestScheduler();
  const saved = [domWindow.setTimeout, domWindow.clearTimeout];
  domWindow.setTimeout = clock.scheduler.setTimeout;
  domWindow.clearTimeout = clock.scheduler.clearTimeout;
  let count = 0,
    h,
    finish,
    content = emptyLogs;
  const api = { deploymentLogTargets: async () => ({ pods: [{ name: "a" }], containers: ["app"] }), deploymentLogs: async () => (++count === 3 ? new Promise((r) => (finish = r)) : "lines" + count) };
  const noop = () => {};
  function Probe() {
    h = usePodDrawerLogs({
      api,
      clusterId: "c",
      pod: { name: "web", namespace: "dev", uid: "uid" },
      resource: "deployments",
      tab: "logs",
      currentObjectKey: "a",
      isDeploymentResource: true,
      setContent: (next) => {
        content = typeof next === "function" ? next(content) : next;
      },
      setError: noop,
    });
    return null;
  }
  let v;
  t.after(() => {
    v?.unmount();
    [domWindow.setTimeout, domWindow.clearTimeout] = saved;
  });
  await React.act(async () => {
    v = mount(React.createElement(Probe));
  });
  await React.act(async () => {
    h.setLogsFollow(true);
  });
  assert.equal(count, 2);
  await React.act(async () => {
    clock.advance(3000);
  });
  assert.equal(count, 3);
  await React.act(async () => {
    clock.advance(10000);
  });
  assert.equal(count, 3);
  await React.act(async () => {
    h.setLogsFollow(false);
  });
  await React.act(async () => finish("late"));
  await React.act(async () => {
    clock.advance(10000);
  });
  assert.equal(count, 4);
  assert.equal(logText(content), "lines4");
});

test("Deployment drops a vanished container on the next poll", async (t) => {
  let h,
    targets = ["app", "old"],
    reads = [];
  const noop = () => {};
  const api = {
    deploymentLogTargets: async () => ({ pods: [{ name: "p" }], containers: targets }),
    deploymentLogs: async (...args) => {
      reads.push(args[3].container);
      return "logs";
    },
  };
  function P() {
    h = usePodDrawerLogs({
      api,
      clusterId: "c",
      pod: { name: "web", namespace: "dev", uid: "uid" },
      resource: "deployments",
      tab: "logs",
      currentObjectKey: "a",
      isDeploymentResource: true,
      setContent: noop,
      setError: noop,
    });
    return null;
  }
  let v;
  await React.act(async () => {
    v = mount(React.createElement(P));
  });
  t.after(() => v.unmount());
  await React.act(async () => {
    h.setLogsContainer("old");
  });
  targets = ["app"];
  await React.act(async () => {
    h.setLogsFollow(true);
  });
  assert.deepEqual(h.deploymentLogContainers, ["app"]);
  assert.equal(reads.at(-1), undefined);
});

test("denied log follow clears visible and buffered lines and stops retrying", () => {
  for (const message of ["Pod log access forbidden", "Pod log access unauthorized", "Could not verify Pod identity. Reopen the Pod."]) {
    const h = harness();
    try {
      h.follow();
      h.act(() => h.socket.open());
      h.act(() => h.socket.receive({ type: "lines", lines: ["private"] }));
      h.advance(100);
      assert.equal(h.content, "private");
      h.act(() => h.socket.receive({ type: "lines", lines: ["buffered"] }));
      h.act(() => h.socket.receive({ type: "error", message }));
      h.advance(5000);
      assert.equal(h.content, "");
      assert.equal(h.following, false);
      assert.equal(h.sockets.length, 1);
    } finally {
      h.close();
    }
  }
});
