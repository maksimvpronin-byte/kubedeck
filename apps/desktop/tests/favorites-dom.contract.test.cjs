const test = require("node:test");
const assert = require("node:assert/strict");
const { loadComponent, mount, React, window } = require("./helpers/dom.cjs");

const { AppSidebar } = loadComponent("components/AppSidebar.tsx");
const KEY = "kubedeck.favoriteResourceTypes";

function sidebar(onSelectResource, selection = {}) {
  return mount(
    React.createElement(AppSidebar, {
      section: "workloads",
      resourceTab: "pods",
      expandedSections: new Set(["workloads"]),
      expandedCrdGroups: new Set(),
      crdGroups: [],
      t: (key) => key,
      onSelectResource,
      ...selection,
    }),
  );
}

test("resource favorites persist across remount, navigate and can be removed", () => {
  window.localStorage.removeItem(KEY);
  const visits = [];
  const go = (...args) => visits.push(args);
  const first = sidebar(go);
  try {
    first.click(first.first(".nav-favorites-heading button"));
    assert.equal(first.text(".nav-favorite-row"), "Pods");
    assert.equal(first.first(".nav-favorites-heading button").getAttribute("aria-pressed"), "true");
    assert.deepEqual(JSON.parse(window.localStorage.getItem(KEY)), ["pods"]);
  } finally {
    first.unmount();
  }
  const second = sidebar(go, { section: "cluster", resourceTab: "nodes" });
  try {
    second.click(second.first(".nav-favorite-row button"));
    assert.deepEqual(visits, [["workloads", "pods"]]);
    second.click(second.first(".nav-favorite-row .nav-favorite-toggle"));
    assert.equal(second.all(".nav-favorite-row").length, 0);
    assert.deepEqual(JSON.parse(window.localStorage.getItem(KEY)), []);
  } finally {
    second.unmount();
    window.localStorage.removeItem(KEY);
  }
});

test("a broken preference does not block resource navigation", () => {
  window.localStorage.setItem(KEY, "{");
  const view = sidebar(() => {});
  try {
    assert.equal(view.all(".nav-favorite-row").length, 0);
    assert.ok(view.first(".nav-children"));
  } finally {
    view.unmount();
    window.localStorage.removeItem(KEY);
  }
});
