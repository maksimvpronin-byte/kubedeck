// Forwarding a port of a Service, from the place people look for it.
//
// Reported from a real cluster: "I could not find port forward on a Service".
// It was there, as an unlabelled icon in the drawer header that looked like the
// Related tab's; the Service's own "How to reach it" section only offered a
// command to copy. And the window it opened offered the Service's targetPorts
// and nodePorts too, which `kubectl port-forward svc/...` refuses.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadComponent, mount, React } = require("./helpers/dom.cjs");

const { ServiceAddressesSection } = loadComponent("components/ServiceAddressesSection.tsx");
const modal = loadComponent("components/PortForwardModal.tsx");

const port = (extra) => ({ name: "", port: 0, targetPort: "", nodePort: 0, protocol: "TCP", appProtocol: "", ...extra });

const service = {
  name: "web",
  namespace: "shop",
  type: "NodePort",
  clusterIp: "10.43.7.21",
  ports: "http · 80 → 8080/TCP, metrics · 9090 → 9090/TCP, dns · 53 → 53/UDP",
  servicePortItems: [
    port({ name: "http", port: 80, targetPort: "8080", nodePort: 31080 }),
    port({ name: "metrics", port: 9090, targetPort: "9090" }),
    port({ name: "dns", port: 53, protocol: "UDP" }),
  ],
};

test("each TCP port of a Service has its own port-forward button, opening on that port", (t) => {
  const asked = [];
  const view = mount(React.createElement(ServiceAddressesSection, { row: service, onPortForward: (value) => asked.push(value), portForwardLabel: "Проброс порта" }));
  t.after(() => view.unmount());

  const buttons = view.all(".service-forward-button");
  assert.deepEqual(
    buttons.map((button) => button.textContent),
    ["Проброс порта · http 80", "Проброс порта · metrics 9090"],
    "UDP is not offered: kubectl forwards TCP only",
  );
  view.click(buttons[1]);
  assert.deepEqual(asked, [9090]);
  // The command to copy stays for whoever wants to run it themselves.
  assert.match(view.text(".service-address-row:last-child code"), /kubectl port-forward -n shop svc\/web 80:80/);
});

test("without a way to start one, the section still offers the command to copy", (t) => {
  const view = mount(React.createElement(ServiceAddressesSection, { row: service }));
  t.after(() => view.unmount());
  assert.equal(view.all(".service-forward-button").length, 0);
  assert.match(view.text(".service-address-row:last-child code"), /svc\/web 80:80/);
});

test("the port-forward window offers a Service its own ports, not targetPorts or nodePorts", () => {
  assert.deepEqual(modal.portChoicesForRow(service, "service"), [80, 9090]);
  assert.equal(modal.defaultPortForwardDraft("services", service).remotePort, 80);
  assert.equal(modal.defaultPortForwardDraft("services", service, 9090).remotePort, 9090);
  assert.equal(modal.defaultPortForwardDraft("services", service).resource, "service");
  // A pod still gets every port it mentions.
  assert.deepEqual(modal.portChoicesForRow({ name: "api", containerPorts: "8080/TCP, 9090/TCP" }, "pod"), [8080, 9090]);
});

test("a Service with nothing to forward to does not offer port forwarding", () => {
  assert.equal(modal.supportsPortForward("services", service), true);
  assert.equal(modal.supportsPortForward("services", { name: "vendor", namespace: "shop", type: "ExternalName", externalName: "api.vendor.example.com" }), false);
  assert.equal(modal.supportsPortForward("services", { name: "dns", namespace: "kube-system", servicePortItems: [port({ port: 53, protocol: "UDP" })] }), false);
});
test("starting a forward locks the entire dialog and restores controls after failure", (t) => {
  const events = [];
  const el = (loading) =>
    React.createElement(modal.PortForwardModal, {
      clusterId: "c",
      clusterName: "test",
      draft: { resource: "service", name: "web", namespace: "shop", localPort: 8888, remotePort: 80 },
      row: service,
      loading,
      onCancel: () => events.push("cancel"),
      onStart: () => events.push("start"),
      onDraftChange: () => events.push("edit"),
    });
  const v = mount(el(true));
  t.after(() => v.unmount());
  for (const control of v.all("button,input")) assert.equal(control.disabled, true, control.outerHTML);
  v.click(v.first("header button"));
  assert.deepEqual(events, []);
  v.update(el(false));
  for (const control of v.all("button,input")) assert.equal(control.disabled, false);
  v.click(v.first("header button"));
  assert.deepEqual(events, ["cancel"]);
});
test("clearing a manual port keeps it editable and cannot start an automatic forward", async (t) => {
  const { window } = require("./helpers/dom.cjs");
  function Dialog() {
    const [draft, setDraft] = React.useState(modal.defaultPortForwardDraft("services", service));
    return React.createElement(modal.PortForwardModal, { clusterId: "c", clusterName: "test", draft, row: service, loading: false, onCancel() {}, onDraftChange: setDraft, onStart() {} });
  }
  const v = mount(React.createElement(Dialog));
  t.after(() => v.unmount());
  const [, input, automatic] = v.all("input");
  const start = v.first("footer .primary");
  const type = async (value) =>
    React.act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(input, value);
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
  v.click(automatic);
  await type("");
  assert.equal(automatic.checked, false);
  assert.equal(input.disabled, false);
  assert.equal(start.disabled, true);
  await type("8123");
  assert.equal(start.disabled, false);
  assert.match(v.text("code"), /8123:80/);
  await type("0");
  assert.equal(start.disabled, true);
  v.click(automatic);
  assert.equal(input.disabled, true);
  assert.equal(start.disabled, false);
});
