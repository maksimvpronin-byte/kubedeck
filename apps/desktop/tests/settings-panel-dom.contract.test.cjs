// The settings form, rendered: the save button is in view at the top, and the
// application is told whether there is anything unsaved to lose.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadComponent, mount, React, window } = require("./helpers/dom.cjs");

// The panel previews the theme it is set to, and announces it with a
// CustomEvent; Node has one of its own that jsdom's window does not accept.
globalThis.CustomEvent = window.CustomEvent;

// The kubeconfig editor is CodeMirror, which does not load here, and it only
// opens from a cluster's menu; nothing below reaches it.
const { SettingsPanel } = loadComponent("components/SettingsPanel.tsx", {
  "react-dom": require("react-dom"),
  "./KubeconfigEditorModal": { KubeconfigEditorModal: () => null },
});

const SETTINGS = {
  kubectlPath: "kubectl",
  theme: "dark",
  language: "en",
  refreshIntervalSeconds: 30,
  llm: { enabled: false, provider: "openai_compatible", baseUrl: "", model: "", apiKeyConfigured: false },
};

const saveButton = (view) => view.all("button").find((button) => button.textContent === "settings.save");

function panel(dirtyReports, props = {}) {
  return React.createElement(SettingsPanel, {
    api: null,
    settings: SETTINGS,
    save: () => {},
    onLanguagePreview: () => {},
    onDirtyChange: (dirty) => dirtyReports.push(dirty),
    t: (key) => key,
    clusters: [],
    activeCluster: null,
    selectedNamespaces: [],
    resourceTab: "pods",
    openingClusterId: null,
    importKubeconfig: () => {},
    openCluster: () => {},
    renameCluster: () => {},
    removeCluster: () => {},
    reorderClusters: () => {},
    reorderingClusters: false,
    onError: () => {},
    ...props,
  });
}

test("the save button sits in the bar at the top of the settings", (t) => {
  const view = mount(panel([]));
  t.after(() => view.unmount());
  const bar = view.first(".settings-save-bar");
  assert.ok(bar, "there is a save bar");
  assert.equal(view.container.querySelector(".settings-panel").firstElementChild, bar, "and it comes first");
  assert.match(bar.textContent, /settings\.save/);
  assert.equal(view.all("button").filter((button) => button.textContent === "settings.save").length, 1, "the button is not also halfway down");
});

test("a change is reported as unsaved, and putting it back is not a change", (t) => {
  const reports = [];
  const view = mount(panel(reports));
  t.after(() => view.unmount());
  assert.equal(reports.at(-1), false, "opening the settings is not a change");
  assert.ok(!view.first(".settings-unsaved"));

  const kubectl = view.container.querySelector("input:not([type])");
  view.type(kubectl, "/usr/local/bin/kubectl");
  assert.equal(reports.at(-1), true);
  assert.equal(view.text(".settings-unsaved"), "settings.unsaved");
  assert.equal(saveButton(view).disabled, false, "there is something to save");

  view.type(kubectl, "kubectl");
  assert.equal(reports.at(-1), false, "the value is back as it was saved");
  assert.equal(saveButton(view).disabled, true, "and nothing to save");
  assert.ok(!view.first(".settings-unsaved"));
});

test("a panel that goes away leaves nothing unsaved behind", () => {
  const reports = [];
  const view = mount(panel(reports));
  view.type(view.container.querySelector("input:not([type])"), "other");
  assert.equal(reports.at(-1), true);
  view.unmount();
  assert.equal(reports.at(-1), false, "leaving was confirmed, or the panel would still be here");
});

test("a fresh copy of the same settings does not wipe what is being edited", (t) => {
  const reports = [];
  const view = mount(panel(reports));
  t.after(() => view.unmount());
  view.type(view.container.querySelector("input:not([type])"), "/opt/kubectl");
  // Importing, renaming or opening a cluster fetches the config again.
  view.update(panel(reports, { settings: JSON.parse(JSON.stringify(SETTINGS)) }));
  assert.equal(view.container.querySelector("input:not([type])").value, "/opt/kubectl", "the edit survives");
  assert.equal(reports.at(-1), true);

  // Settings that really changed - saved elsewhere - do replace the form.
  view.update(panel(reports, { settings: { ...SETTINGS, kubectlPath: "/usr/bin/kubectl" } }));
  assert.equal(view.container.querySelector("input:not([type])").value, "/usr/bin/kubectl");
  assert.equal(reports.at(-1), false);
});

test("remembered SSH hosts are table rows as wide as their header, with the fingerprint whole", async (t) => {
  const fingerprint = "SHA256:Lcl2/VOugZVEVKaQ9n3mZcT7yX1bR4pW8sDfGhJkL0M";
  const api = {
    llmStatus: async () => ({ secretStorageAvailable: true }),
    knownSshHosts: async () => ({ items: [{ host: "10.50.48.24", port: 22, algorithm: "ssh-ed25519", fingerprint, rememberedAt: "2026-08-24T12:09:08Z" }] }),
    resourceCacheStatus: async () => ({ items: [], ttlSeconds: 15 }),
    watchStatus: async () => ({ mode: "cache-invalidation", total: 0, active: 0, watches: [] }),
  };
  const view = mount(panel([], { api }));
  t.after(() => view.unmount());
  // Remembered hosts live in the SSH section.
  view.click(view.all(".settings-nav button").find((button) => button.textContent.includes("settings.section.ssh")));
  await React.act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  const row = view.first(".settings-known-hosts tbody tr");
  assert.ok(row, "the remembered host is listed");
  // A flex class on the last cell took it out of the table's columns: rows came
  // out narrower than the header, with the Forget button cut off.
  assert.ok(![...row.children].some((cell) => cell.classList.contains("row-actions")));
  assert.equal(row.children.length, view.all(".settings-known-hosts thead th").length);
  assert.equal(view.first(".settings-known-hosts-fingerprint").getAttribute("title"), fingerprint);
});

test("settings are sections, one at a time, and a section with unsaved changes is marked", (t) => {
  const view = mount(panel([]));
  t.after(() => view.unmount());
  const nav = () => view.all(".settings-nav button");
  view.click(nav()[0]);
  assert.deepEqual(
    nav().map((button) => button.textContent),
    ["settings.section.general", "settings.section.clusters", "settings.section.ssh", "settings.section.llm", "settings.section.diagnostics", "settings.section.activity"],
  );
  assert.ok(view.first('.settings-nav button[aria-current="page"]').textContent.includes("general"));
  assert.ok(!view.first(".settings-llm-card"), "only the open section is on the page");

  view.type(view.container.querySelector("input:not([type])"), "/opt/kubectl");
  assert.ok(nav()[0].querySelector(".settings-nav-dirty"), "General holds an unsaved change");
  assert.ok(!nav()[3].querySelector(".settings-nav-dirty"));

  view.click(nav()[3]);
  assert.ok(view.first(".settings-llm-card"));
  assert.ok(nav()[0].querySelector(".settings-nav-dirty"), "and says so from another section");
});

test("general settings apply history defaults and save valid per-window and total budgets", async (t) => {
  let saved;
  const reports = [];
  const view = mount(
    panel(reports, {
      save: (value) => {
        saved = value;
      },
    }),
  );
  t.after(() => view.unmount());
  view.click(view.all(".settings-nav button")[0]);
  const controls = view
    .all("label")
    .filter((l) => l.textContent.startsWith("settings.logHistory."))
    .map((l) => l.querySelector("select"));
  assert.deepEqual(
    controls.map((c) => c.value),
    ["100000", "32", "128"],
  );
  const change = (i, value) =>
    React.act(() => {
      controls[i].value = String(value);
      controls[i].dispatchEvent(new window.Event("change", { bubbles: true }));
    });
  change(0, 25000);
  change(1, 128);
  change(2, 64);
  assert.equal(controls[1].value, "64");
  assert.ok(reports.at(-1));
  await React.act(async () => saveButton(view).click());
  assert.deepEqual(saved.logHistory, { lines: 25000, sessionMiB: 64, totalMiB: 64 });
});
test("the entire settings form is locked until the save settles", async (t) => {
  let finish;
  const v = mount(panel([], { save: () => new Promise((resolve) => (finish = resolve)) }));
  t.after(() => v.unmount());
  v.click(v.all(".settings-nav button")[0]);
  const input = v.first("input:not([type])");
  v.type(input, "/opt/kubectl");
  v.click(saveButton(v));
  assert.ok(input.matches(":disabled"));
  await React.act(async () => finish());
  assert.ok(!input.matches(":disabled"));
});
test("a failed save cannot publish SSH defaults to new sessions", async (t) => {
  const v = mount(
    panel([], {
      save: async () => {
        throw Error("fixture refused save");
      },
    }),
  );
  t.after(() => v.unmount());
  const { resolveSshDefaults } = loadComponent("utils/sshDefaults.ts");
  const initial = resolveSshDefaults(SETTINGS);
  v.click(v.all(".settings-nav button")[2]);
  v.type(v.first('input[placeholder="pronin.mv_adm"]'), "fixture-user");
  await React.act(async () => v.click(saveButton(v)));
  assert.deepEqual(resolveSshDefaults(SETTINGS), initial);
});

test("LLM test result is discarded after URL changes", async (t) => {
  let done;
  const v = mount(panel([], { api: { knownSshHosts: async () => ({ items: [] }), llmStatus: async () => ({ secretStorageAvailable: true }), testLlm: () => new Promise((r) => (done = r)) } }));
  t.after(() => v.unmount());
  v.click(v.all(".settings-nav button")[3]);
  const field = v.all(".settings-llm-card input")[1];
  v.type(field, "https://old.invalid");
  v.click(v.all("button").find((b) => b.textContent.includes("llm.testConnection")));
  v.type(field, "https://new.invalid");
  await React.act(async () => {
    done({ ok: true });
  });
  assert.equal(v.first(".settings-llm-card .success"), null);
});

test("an unsaved LLM credential cannot follow a provider URL edit", (t) => {
  const v = mount(panel([]));
  t.after(() => v.unmount());
  v.click(v.all(".settings-nav button")[3]);
  const url = v.all(".settings-llm-card input")[1];
  const key = v.first('.settings-llm-card input[type="password"]');
  v.type(url, "https://one.invalid");
  v.type(key, "first-provider-key");
  assert.equal(key.value, "first-provider-key");
  v.type(url, "https://two.invalid");
  assert.equal(key.value, "");
});
