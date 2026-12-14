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
  const setError = () => {};
  const api = {
    podLogs,
    podLogsStreamUrl: (clusterId, namespace, name) => `ws://gateway/${clusterId}/${namespace}/${name}`,
    parsePodLogsStreamMessage: (raw) => JSON.parse(raw),
  };
  let logs;
  function Probe({ row, clusterId = "cluster-a" }) {
    logs = usePodDrawerLogs({ api, clusterId, pod: row, resource: "pods", tab: "logs", currentObjectKey: "pods/default/api", isDeploymentResource: false, setContent, setError });
    return null;
  }
  const view = mount(React.createElement(Probe, { row }));
  return {
    get content() {
      return logText(content);
    },
    contents,
    get socket() {
      return FakeSocket.instances.at(-1);
    },
    sockets: FakeSocket.instances,
    follow() {
      React.act(() => logs.setLogsFollow(true));
    },
    rerender(row, clusterId) {
      view.update(React.createElement(Probe, { row, clusterId }));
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
  const workspace = (dock) => React.createElement(LogWorkspace, { api, clusters, t: (key) => key, dock, onOpenResource });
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

    view.update(workspace(null));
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

test("a finished stream stays finished, a failing one is retried further apart", () => {
  const h = harness();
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
    h.act(() => h.socket.receive({ type: "ended", exitCode: 0 }));
    h.act(() => h.socket.drop());
    h.advance(Math.max(...LOG_STREAM_RETRY_DELAYS_MS) * 2);
    assert.equal(h.sockets.length, 2, "no reconnect loop after the stream reached its end");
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
