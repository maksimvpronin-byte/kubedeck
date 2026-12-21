// The LLM tab, rendered and clicked on.
//
// These replace grep contracts over LlmTab.tsx. The promise they hold is a
// privacy one - no log line and no Secret value may reach a third-party model -
// and it was held by `assert.doesNotMatch(source, /logs\s*:/)`. That regular
// expression reads one file and sees one spelling of one call: it would pass if
// the call were renamed, if the logs arrived through a prop the tab spreads into
// the payload, or if a second file did the fetching. What is actually promised
// is a property of the request that leaves the tab, so that is what these check,
// by looking at every key of it rather than at the source that built it.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadComponent, mount, React } = require("./helpers/dom.cjs");

const { LlmTab } = loadComponent("components/LlmTab.tsx", {
  // Imported for its type only; loading the real client would drag the whole
  // transport in to prove nothing about this tab.
  yaml: require("yaml"),
  "../api": { ApiClient: class {}, ApiError: class {} },
});

const ROW = { uid: "uid-1", name: "api-server", namespace: "kube-system", kind: "Pod", phase: "Running" };
const SETTINGS = { llm: { enabled: true, baseUrl: "http://localhost:1234", model: "local-model" } };

// Every call the tab makes, in order, whatever it is named. A recorder rather
// than a list of stubs, so a method nobody predicted still shows up.
function recordingApi(overrides = {}) {
  const calls = [];
  const answers = {
    resourceText: async () => "apiVersion: v1\nkind: Pod\nmetadata: {uid: uid-1}\n",
    resourceEvents: async () => ({ items: [] }),
    relatedResources: async () => ({ items: [] }),
    analyzeResourceWithLlm: async () => ({ answer: "ok", model: "local-model", elapsedMs: 5, contextChars: 10, truncated: false }),
    previewLlmResourcePrompt: async () => ({ messages: [{ role: "system", content: "you are a diagnostician" }] }),
    ...overrides,
  };
  const api = new Proxy(
    {},
    {
      get(_target, name) {
        if (typeof name !== "string") return undefined;
        return (...args) => {
          calls.push({ name, args });
          const answer = answers[name];
          if (!answer) throw new Error(`the tab called api.${name}, which this test did not expect`);
          return answer(...args);
        };
      },
    },
  );
  return { api, calls };
}

function props(api, extra = {}) {
  return {
    api,
    clusterId: "cluster-a",
    resource: "pods",
    row: ROW,
    settings: SETTINGS,
    yaml: "",
    describe: "",
    events: [],
    relatedLinks: [],
    loading: false,
    answer: "",
    model: "",
    elapsedMs: 0,
    contextChars: 0,
    truncated: false,
    error: null,
    copyLabel: "Copy",
    t: (key) => key,
    onLoadingChange: () => {},
    onAnswer: () => {},
    onError: () => {},
    onCopy: () => {},
    ...extra,
  };
}

// The tab's work is asynchronous - it collects four things before it sends
// anything - so a click has to be awaited rather than merely dispatched.
async function clickAndSettle(target) {
  await React.act(async () => {
    target.dispatchEvent(new (require("./helpers/dom.cjs").window.MouseEvent)("click", { bubbles: true }));
  });
}

const analyzeButton = (view) => view.all(".llm-tab-actions button")[0];
const promptButton = (view) => view.all(".llm-tab-actions button")[1];

// Walks the whole payload, not its top level: logs that arrived through a
// spread prop would sit one level down, which is exactly where a regex over the
// source cannot look.
function keysDeep(value, found = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) keysDeep(item, found);
  } else if (value && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      found.add(key);
      keysDeep(inner, found);
    }
  }
  return found;
}

test("analysing a resource never asks for its logs", async (t) => {
  const { api, calls } = recordingApi();
  const view = mount(React.createElement(LlmTab, props(api)));
  t.after(() => view.unmount());

  await clickAndSettle(analyzeButton(view));

  // Not "podLogs was not called" - nothing whose name mentions logs was.
  const askedForLogs = calls.filter((call) => /log/i.test(call.name));
  assert.deepEqual(askedForLogs, [], `the tab called ${askedForLogs.map((c) => c.name).join(", ")}`);

  // And it did send something, or the assertion above would pass on a tab that
  // does nothing at all.
  assert.ok(
    calls.some((call) => call.name === "analyzeResourceWithLlm"),
    "the tab must actually send an analysis",
  );
});

test("the request is built from named parts, and logs are not one of them", (t) => {
  // The stronger form of the promise. The old contract said the source does not
  // contain `logs:`; this says what the payload is, so a part added to it later
  // has to be added here too and cannot arrive unnoticed.
  //
  // Note what this does NOT claim: the tab spreads the row it was handed into
  // `resourceObject`, so whatever a row carries goes to the model. That is safe
  // because of where rows are built, not because of anything here - `meta()`
  // puts labels but no annotations on a row, so no last-applied-configuration
  // travels, and `keyValueSummary` gives a Secret only its key names and a
  // count, never a value. Those guarantees belong to the normalizers and are
  // tested there.
  const { api, calls } = recordingApi();
  const view = mount(React.createElement(LlmTab, props(api)));
  t.after(() => view.unmount());

  return clickAndSettle(analyzeButton(view)).then(() => {
    const [request] = calls.find((call) => call.name === "analyzeResourceWithLlm").args;
    assert.deepEqual(Object.keys(request).sort(), ["clusterId", "describe", "events", "kind", "name", "namespace", "relatedResources", "resource", "resourceObject", "usageHistory", "yaml"]);
    assert.deepEqual(request.resourceObject, ROW);
  });
});

test("the request carries no language preference, so the answer does not follow the interface", async (t) => {
  // Sending the UI preference made the answer switch to English, because
  // "system" - the default - matched neither branch of the prompt's language
  // rule. The analysis is always written in one language, chosen by the prompt.
  const { api, calls } = recordingApi();
  const view = mount(React.createElement(LlmTab, props(api)));
  t.after(() => view.unmount());

  await clickAndSettle(analyzeButton(view));

  const [request] = calls.find((call) => call.name === "analyzeResourceWithLlm").args;
  const language = [...keysDeep(request)].filter((key) => /^language$/i.test(key));
  assert.deepEqual(language, [], "the request carries a language preference");
});

test("the prompt preview shows the reader exactly what the analysis would send", async (t) => {
  // The preview is worth having only if it previews the real thing. Both paths
  // build their payload from the same place, and this is what says so.
  const { api, calls } = recordingApi();
  const view = mount(React.createElement(LlmTab, props(api)));
  t.after(() => view.unmount());

  await clickAndSettle(analyzeButton(view));
  await clickAndSettle(promptButton(view));

  const sent = calls.find((call) => call.name === "analyzeResourceWithLlm").args[0];
  const previewed = calls.find((call) => call.name === "previewLlmResourcePrompt").args[0];
  assert.deepEqual(previewed, sent);
});

test("an open prompt can be hidden while an analysis is still running", async (t) => {
  // Hiding an open prompt is local: it never waits on anything. Tying the button
  // to the shared busy flag left the prompt stuck on screen for as long as the
  // model took to answer.
  const { api, calls } = recordingApi();
  const view = mount(React.createElement(LlmTab, props(api)));
  t.after(() => view.unmount());

  await clickAndSettle(promptButton(view));
  assert.ok(view.first(".llm-prompt-preview"), "the preview should be open");

  // The analysis starts and does not finish while the reader is looking.
  view.update(React.createElement(LlmTab, props(api, { loading: true })));

  const before = calls.length;
  const hide = promptButton(view);
  assert.equal(hide.disabled, false, "the hide button must not wait on the analysis");
  await clickAndSettle(hide);

  assert.ok(!view.first(".llm-prompt-preview"), "the preview should be closed");
  assert.equal(calls.length, before, "hiding the prompt must not call the backend");
});

test("a second analysis cannot be started while one is in flight", async (t) => {
  const { api } = recordingApi();
  const view = mount(React.createElement(LlmTab, props(api, { loading: true })));
  t.after(() => view.unmount());

  assert.equal(analyzeButton(view).disabled, true);
});

test("an analysis that answers after the drawer moved on is not shown for the next object", async () => {
  let finish;
  const { api } = recordingApi({
    analyzeResourceWithLlm: () =>
      new Promise((resolve) => {
        finish = () => resolve({ answer: "about api-server", model: "local-model", elapsedMs: 5, contextChars: 10, truncated: false });
      }),
  });
  const answers = [];
  const loading = [];
  const handlers = { onAnswer: (value) => answers.push(value.answer), onLoadingChange: (value) => loading.push(value) };
  const view = mount(React.createElement(LlmTab, props(api, handlers)));
  try {
    const analyze = view.all("button").find((button) => button.textContent.includes("llm.analyze"));
    await React.act(async () => analyze.dispatchEvent(new (require("./helpers/dom.cjs").window.MouseEvent)("click", { bubbles: true })));
    // The drawer moves to another pod while the model is still thinking.
    view.update(React.createElement(LlmTab, props(api, { ...handlers, row: { ...ROW, uid: "uid-2", name: "worker" } })));
    await React.act(async () => {
      finish();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.deepEqual(answers, [], "the answer about api-server is not put under worker");
    assert.deepEqual(loading, [true], "and it does not switch off a spinner that is no longer its own");
  } finally {
    view.unmount();
  }
});

test("an unmounted analysis cannot overwrite a newer drawer answer, even after returning", async (t) => {
  const { usePodDrawerLlm } = loadComponent("hooks/usePodDrawerLlm.ts");
  const tasks = [];
  const { api } = recordingApi({ resourceText: async (_c, _r, _ns, name) => "metadata: {uid: " + name + "}", analyzeResourceWithLlm: () => new Promise((resolve) => tasks.push(resolve)) });
  function Harness({ name, shown }) {
    const m = usePodDrawerLlm(name);
    return shown ? React.createElement(LlmTab, props(api, { ...m, row: { ...ROW, name, uid: name }, onAnswer: m.setAnswer, onLoadingChange: m.setLoading, onError: m.setError })) : null;
  }
  const el = (name, shown = true) => React.createElement(Harness, { name, shown });
  const v = mount(el("a"));
  t.after(() => v.unmount());
  await clickAndSettle(analyzeButton(v));
  v.update(el("a", false));
  v.update(el("b"));
  await clickAndSettle(analyzeButton(v));
  v.update(el("b", false));
  v.update(el("a"));
  await clickAndSettle(analyzeButton(v));
  for (const i of [2, 1, 0]) await React.act(async () => tasks[i]({ answer: "result-" + i, model: "local", elapsedMs: 5, contextChars: 1, truncated: false }));
  assert.match(v.container.textContent, /result-2/);
});
test("analysis and preview reject missing or changed live UID even with cached YAML", async (t) => {
  for (const text of ["metadata: {uid: replacement}", "metadata: {}", "bad: [", null]) {
    const { api, calls } = recordingApi({
      resourceText: async () => {
        if (text === null) throw new Error("timeout");
        return text;
      },
    });
    const errors = [];
    const v = mount(React.createElement(LlmTab, props(api, { yaml: "metadata: {uid: uid-1}", onError: (e) => e && errors.push(e) })));
    t.after(() => v.unmount());
    await clickAndSettle(analyzeButton(v));
    await clickAndSettle(promptButton(v));
    assert.equal(errors.length, 2);
    assert.equal(
      calls.some((c) => /analyzeResource|previewLlm/.test(c.name)),
      false,
    );
  }
});
test("closing the drawer during collection cancels preview and analysis before dispatch", async () => {
  for (const button of [analyzeButton, promptButton]) {
    let finish, signal;
    const { api, calls } = recordingApi({
      resourceEvents: (...args) =>
        new Promise((r) => {
          finish = r;
          signal = args.at(-1);
        }),
    });
    const v = mount(React.createElement(LlmTab, props(api)));
    await clickAndSettle(button(v));
    v.unmount();
    assert.equal(signal.aborted, true);
    await React.act(async () => finish({ items: [] }));
    assert.equal(
      calls.some((c) => /analyzeResource|previewLlm/.test(c.name)),
      false,
    );
  }
});

test("denied event reads never send cached events to a provider", async (t) => {
  const { api, calls } = recordingApi({
    resourceEvents: async () => {
      throw { code: "FORBIDDEN", message: "access denied" };
    },
  });
  const view = mount(React.createElement(LlmTab, props(api, { events: [{ message: "prior-user-event" }] })));
  t.after(() => view.unmount());
  await clickAndSettle(analyzeButton(view));
  assert.equal(
    calls.some((call) => call.name === "analyzeResourceWithLlm"),
    false,
  );
});
