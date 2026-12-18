const test = require("node:test");
const assert = require("node:assert/strict");
const { loadComponent, mount, React, window } = require("./helpers/dom.cjs");
const ru = require("../src/renderer/locales/ru.json");
const { HelpPanel } = loadComponent("components/HelpPanel.tsx");
test("help searches the text of guides, displays steps and opens About", async (t) => {
  window.kubedeck = { getDesktopInfo: async () => ({ appVersion: "3.3.0" }) };
  let about = 0;
  let view;
  await React.act(async () => {
    view = mount(
      React.createElement(HelpPanel, {
        t: (key) => ru[key] || key,
        onOpenAbout: () => {
          about += 1;
        },
      }),
    );
  });
  t.after(() => {
    view.unmount();
    delete window.kubedeck;
  });
  const search = view.first('input[type="search"]');
  assert.match(view.container.textContent, /v3\.3\.0/);
  assert.equal(view.all(".help-guide-steps").length, 0);
  view.click(view.all(".help-grid button")[0]);
  assert.equal(view.all(".help-guide-steps").length, 1);
  view.type(search, "предупреждений");
  assert.match(view.container.textContent, /Разобрать сбой/);
  assert.doesNotMatch(view.container.textContent, /Подключить кластер/);
  view.type(search, "no-matches-382");
  assert.match(view.first('[role="status"]').textContent, /Ничего не найдено/);
  view.type(search, "");
  view.click(view.all("button").find((button) => button.textContent === ru["help.faq.openAbout"]));
  assert.equal(about, 1);
});
