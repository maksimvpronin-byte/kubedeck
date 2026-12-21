// The bottom terminal panel, with the terminals themselves stubbed out: what is
// under test is the tabs and the panel around them, not xterm.
const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const { loadComponent, mount, React, window } = require("./helpers/dom.cjs");
const { useBottomTerminals } = loadComponent("hooks/useBottomTerminals.ts");

// The terminal offers a way to switch containers, as the real one does.
const { BottomTerminalPanel } = loadComponent("components/BottomTerminalPanel.tsx", {
  "react-dom": require("react-dom"),
  "./TerminalTab": {
    TerminalTab: ({ container, setContainer }) => React.createElement("button", { className: "switch-container", onClick: () => setContainer("sidecar") }, `in ${container}`),
  },
  "./NodeSshTab": { NodeSshTab: () => null },
});

const CLUSTER = { id: "c1", displayName: "prod" };
const POD = { uid: "p1", name: "api-server", namespace: "default" };
const NODE = { uid: "n1", name: "worker" };

function Harness({ controller, clusters, setError = () => {} }) {
  const terminals = useBottomTerminals({ activeCluster: CLUSTER, clusters, t: (key) => key, setError });
  if (controller) controller.current = terminals;
  React.useEffect(() => {
    terminals.openBottomTerminal(POD, ["app", "sidecar"], "app");
    // Opened once, on mount.
  }, []);
  if (!terminals.bottomTerminals.length) return null;
  return React.createElement(BottomTerminalPanel, {
    api: {},
    targets: terminals.bottomTerminals,
    activeId: terminals.activeBottomTerminalId,
    openToken: terminals.bottomTerminalOpenToken,
    t: (key) => key,
    onActivate: terminals.setActiveBottomTerminalId,
    onClose: terminals.closeBottomTerminal,
    onContainerChange: terminals.setBottomTerminalContainer,
  });
}

test("a terminal switched to another container says so on its tab", () => {
  const view = mount(React.createElement(Harness));
  try {
    assert.match(view.text(".bottom-terminal-tab small"), /app/);
    view.click(view.first(".switch-container"));
    assert.match(view.text(".bottom-terminal-tab small"), /sidecar/, "the tab names the container the terminal is in now");
    assert.match(view.first(".bottom-terminal-tab button").getAttribute("title"), /sidecar/);
    assert.equal(view.text(".switch-container"), "in sidecar");
  } finally {
    view.unmount();
  }
});

test("detaching and returning a tab moves the same terminal, and reopening raises its window", () => {
  const originalOpen = window.open;
  const popup = new JSDOM("<!DOCTYPE html><html><body></body></html>");
  popup.window.requestAnimationFrame = (callback) => {
    callback(0);
    return 1;
  };
  let frameName;
  let onNativeClose;
  const actions = [];
  window.open = (_url, name) => {
    frameName = name;
    return popup.window;
  };
  window.kubedeck = {
    detachedWindowAction: (name, action) => actions.push([name, action]),
    onReturnDetachedWindow: (callback) => {
      onNativeClose = callback;
      return () => {
        onNativeClose = null;
      };
    },
  };
  const controller = { current: null };
  const errors = [];
  const view = mount(React.createElement(Harness, { controller, setError: (error) => errors.push(error) }));
  try {
    const terminal = view.first(".switch-container");
    view.click(view.first(".bottom-terminal-detach"));
    assert.ok(view.first(".bottom-terminal-panel").hidden);
    assert.ok(popup.window.document.querySelector(".switch-container") === terminal);
    view.click(terminal);
    assert.equal(terminal.textContent, "in sidecar");
    assert.match(popup.window.document.title, /sidecar/);
    view.update(React.createElement(Harness, { controller, clusters: [{ ...CLUSTER, displayName: "renamed" }], setError: (error) => errors.push(error) }));
    assert.match(popup.window.document.title, /renamed/);
    assert.ok(popup.window.document.querySelector(".switch-container") === terminal);

    React.act(() => controller.current.openBottomTerminal(POD, ["app", "sidecar"], "sidecar"));
    assert.deepEqual(actions, [[frameName, "focus"]]);
    assert.equal(controller.current.bottomTerminals.length, 1);
    React.act(() => controller.current.openBottomNodeSsh(NODE));
    assert.match(view.text(".bottom-terminal-tab"), /worker/);
    assert.ok(popup.window.document.querySelector(".switch-container") === terminal);
    for (let i = 0; i < 4; i++) {
      React.act(() => controller.current.openBottomNodeSsh({ uid: `n${i + 2}`, name: `worker-${i + 2}` }));
    }
    assert.equal(controller.current.bottomTerminals.length, 5);
    assert.equal(errors[0].code, "LIMIT_REACHED");

    React.act(() => onNativeClose(frameName));
    assert.ok(view.first(".switch-container") === terminal);
    assert.equal(view.first(".bottom-terminal-tab button").getAttribute("aria-selected"), "true");
    assert.deepEqual(actions.at(-1), [frameName, "close"]);
    assert.equal(popup.window.document.body.children.length, 0);

    window.open = () => null;
    view.click(view.first('[aria-label="terminals.detach"]'));
    assert.ok(view.first(".switch-container") === terminal);
    assert.equal(view.text('[role="alert"]'), "terminals.detachFailed");
    window.open = (_url, name) => {
      frameName = name;
      return popup.window;
    };
    view.click(view.first('[aria-label="terminals.detach"]'));
    view.click(popup.window.document.querySelector('[aria-label="terminals.close"]'));
    assert.equal(controller.current.bottomTerminals.length, 4);
    assert.ok(!view.first(".switch-container"));
    assert.deepEqual(actions.at(-1), [frameName, "close"]);
  } finally {
    view.unmount();
    window.open = originalOpen;
    delete window.kubedeck;
    popup.window.close();
  }
});
test("equivalent settings refresh preserves SSH draft", (t) => {
  const { NodeSshTab } = loadComponent("components/NodeSshTab.tsx", {
    "@xterm/xterm": {
      Terminal: class {
        loadAddon() {}
        open() {}
        writeln() {}
        onData() {}
        onSelectionChange() {}
        dispose() {}
      },
    },
    "@xterm/addon-fit": {
      FitAddon: class {
        fit() {}
      },
    },
    "../utils/terminalTheme": { terminalThemeFromCss() {} },
    "../utils/xtermSession": { pasteOnRightClick: () => () => {}, terminalStatusClass: () => "", disconnectTerminal: () => {} },
    "../hooks/useTerminalViewport": { useTerminalViewport: () => {} },
  });
  const el = () =>
    React.createElement(NodeSshTab, {
      clusterId: "a",
      node: { uid: "n", name: "node" },
      settings: { ssh: { defaultUsername: "test", defaultAuthMethod: "password", useJumpHost: true, jumpAuthMethod: "password" } },
    });
  const v = mount(el());
  t.after(() => v.unmount());
  v.type(v.first("input"), "custom-host");
  v.update(el());
  assert.equal(v.first("input").value, "custom-host");
  const password = v.first('input[type="password"]');
  const jumpPassword = v.first('.node-ssh-jump-grid input[type="password"]');
  v.type(password, "target-credential");
  v.type(jumpPassword, "jump-credential");
  v.update(el());
  assert.equal(password.value, "target-credential");
  v.type(v.first("input"), "other-host");
  assert.equal(password.value, "");
  assert.equal(jumpPassword.value, "jump-credential");
  v.type(v.first(".node-ssh-jump-grid input"), "another-bastion");
  assert.equal(jumpPassword.value, "");
});

test("cluster cleanup cannot remove a terminal opened while it waited", (t) => {
  let h;
  function P({ id }) {
    h = useBottomTerminals({ activeCluster: { id, displayName: id }, t: (x) => x, setError() {} });
    return null;
  }
  const v = mount(React.createElement(P, { id: "a" }));
  t.after(() => v.unmount());
  const stale = h.removeClusterTerminals;
  v.update(React.createElement(P, { id: "b" }));
  React.act(() => h.openBottomNodeSsh({ name: "n", uid: "1" }));
  React.act(() => stale("a"));
  assert.deepEqual(
    h.bottomTerminals.map((x) => x.clusterId),
    ["b"],
  );
});
