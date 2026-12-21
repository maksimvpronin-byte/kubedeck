// Coloured log output, rendered by the real LogsTab.
//
// Reported from a real cluster: programs that colour their output (loggers,
// test runners, anything that thinks it has a terminal) write escape sequences
// into the log, and the Logs tab printed them - a box for the escape character
// and "[32m" after it - instead of the colours they ask for.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadComponent, mount, React } = require("./helpers/dom.cjs");

const { logSnapshot, logText, appendLogs, createLogSearch } = loadComponent("utils/logHistory.ts");
const ansi = loadComponent("utils/ansi.ts");
const { LogsTab } = loadComponent("components/LogsTab.tsx");

const ESC = "\x1b";

function logs(t, content, { query: initialQuery = "", ...extra } = {}) {
  function Probe() {
    const [query, setQuery] = React.useState(initialQuery);
    const [filterMatches, setFilterMatches] = React.useState(false);
    return React.createElement(LogsTab, {
      content: typeof content === "string" ? logSnapshot(content) : content,
      loading: false,
      query,
      onQueryChange: setQuery,
      filterMatches,
      onFilterMatchesChange: setFilterMatches,
      tail: 100,
      onTailChange: () => {},
      previous: false,
      onPreviousChange: () => {},
      timestamps: false,
      onTimestampsChange: () => {},
      follow: false,
      onFollowChange: () => {},
      containers: ["app"],
      selectedContainer: "app",
      onContainerChange: () => {},
      onRefresh: () => {},
      refreshFailed: false,
      t: (key) => key,
      onCopy: () => {},
      downloadLoading: false,
      onDownloadVisible: () => {},
      onDownloadFull: () => {},
      ...extra,
    });
  }
  const view = mount(React.createElement(Probe));
  t.after(() => view.unmount());
  return view;
}

test("escape sequences are shown as colours, not as characters", (t) => {
  const view = logs(t, `${ESC}[32mINFO${ESC}[0m server started\n${ESC}[1;31mERROR${ESC}[0m ${ESC}]0;title${ESC}\\boom${ESC}[K`);
  const output = view.first(".logs-output");
  assert.equal(output.textContent, "INFO server started\nERROR boom");
  assert.doesNotMatch(output.textContent, /\x1b|\[\d+m/);

  const [info, error] = view.all(".log-line span[style]");
  assert.equal(info.textContent, "INFO");
  assert.equal(info.style.color, "var(--terminal-green, #86c59d)");
  assert.equal(error.textContent, "ERROR");
  assert.equal(error.style.color, "var(--terminal-red, #d98787)");
  assert.equal(error.style.fontWeight, "700");
});

test("the filter and the search read the text on screen, not the escapes", (t) => {
  // "32mready" is in the raw text but not on screen; "ready" spans a colour change.
  const view = logs(t, `${ESC}[32mrea${ESC}[33mdy${ESC}[0m\nother line`, { query: "ready" });
  assert.equal(view.text(".logs-output"), "ready\nother line");
  const marks = view.all(".log-line mark");
  assert.equal(marks.length, 1, "one occurrence is one mark, even across two colours");
  assert.equal(marks[0].textContent, "ready");
  assert.equal(marks[0].querySelectorAll("span[style]").length, 2);

  view.toggle(view.first(".logs-search-row input[type=checkbox]"));
  assert.equal(view.text(".logs-search span"), "1/2");
  assert.equal(view.text(".logs-output"), "ready");
  view.type(view.first(".logs-search input"), "32m");
  assert.equal(view.text(".logs-output"), "logs.noMatches");
});

test("search keeps the surrounding log lines unless Matches only is enabled", (t) => {
  const content = "startup\nERROR opening file\nretrying\nerror again: error\nshutdown";
  const downloads = [];
  const view = logs(t, content, { onDownloadVisible: (text) => downloads.push(text) });
  const search = view.first(".logs-search input");
  const filter = view.first(".logs-search-row input[type=checkbox]");
  view.type(search, "  error  ");
  assert.equal(filter.checked, false);
  assert.equal(view.text(".logs-output"), content);
  assert.equal(view.text(".match-counter"), "0/3");
  assert.equal(view.all(".logs-output mark").length, 3);

  React.act(() => search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, shiftKey: true })));
  assert.equal(view.text(".match-counter"), "3/3");
  view.toggle(filter);
  assert.equal(view.text(".logs-output"), "ERROR opening file\nerror again: error");
  assert.equal(view.text(".logs-search span"), "2/5");
  assert.equal(view.text(".match-counter"), "3/3");
  assert.equal(view.text(".logs-output mark.is-current"), "error");
  view.click(view.first('[aria-label="logs.nextMatch"]'));
  assert.equal(view.text(".logs-output mark.is-current"), "ERROR");

  view.click(view.first('[aria-label="logs.download"]'));
  view.click(view.first(".logs-download-choice-actions button"));
  assert.deepEqual(downloads, ["ERROR opening file\nerror again: error"]);

  view.type(search, "missing");
  assert.equal(view.text(".logs-output"), "logs.noMatches");
  view.toggle(filter);
  assert.equal(view.text(".logs-output"), content);
  assert.equal(view.text(".match-counter"), "0/0");
  view.click(view.first('[aria-label="logs.download"]'));
  view.click(view.first(".logs-download-choice-actions button"));
  assert.equal(downloads[1], content);

  view.toggle(filter);
  view.type(search, "");
  assert.equal(view.text(".logs-output"), content);
});

test("a colour carries into the next line until it is reset", () => {
  const lines = ansi.parseAnsiLines([`${ESC}[31mTraceback:`, "  at frame", `${ESC}[0mdone`]);
  assert.deepEqual(
    lines.map((line) => line.text),
    ["Traceback:", "  at frame", "done"],
  );
  assert.equal(lines[1].runs[0].style.color, "var(--terminal-red, #d98787)");
  assert.deepEqual(lines[2].runs, []);
});

test("256-colour and true-colour codes are read, bright colours keep the theme palette", () => {
  const [line] = ansi.parseAnsiLines([`${ESC}[38;5;196ma${ESC}[38;2;10;20;30mb${ESC}[94mc${ESC}[48;5;2md`]);
  assert.equal(line.text, "abcd");
  assert.deepEqual(
    line.runs.map((run) => run.style.color),
    ["rgb(255 0 0)", "rgb(10 20 30)", "var(--terminal-bright-blue, #9cc4e6)", "var(--terminal-bright-blue, #9cc4e6)"],
  );
  assert.equal(line.runs[3].style.backgroundColor, "var(--terminal-green, #86c59d)");
});

test("copying the entire filtered log pane includes rows outside the virtual window", (t) => {
  const lines = Array.from({ length: 500 }, (_, i) => (i % 2 ? "skip " : "keep ") + i);
  const view = logs(t, lines.join("\n"), { query: "keep" });
  view.toggle(view.first(".logs-search-row input[type=checkbox]"));
  const output = view.first(".logs-output");
  assert.doesNotMatch(output.textContent, /keep 498/);
  const range = document.createRange();
  range.selectNodeContents(output);
  const selection = document.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  t.after(() => selection.removeAllRanges());
  let copied;
  const event = new window.Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { setData: (_, text) => (copied = text) } });
  output.dispatchEvent(event);
  assert.ok(event.defaultPrevented);
  assert.equal(copied, lines.filter((line) => line.startsWith("keep")).join("\n"));
});

test("copying takes the text without escapes", () => {
  assert.equal(ansi.stripAnsi(`${ESC}[32mok${ESC}[0m ${ESC}[2Kdone`), "ok done");
  assert.equal(ansi.stripAnsi("plain"), "plain");
});

for (const deploymentLogs of [false, true]) {
  test((deploymentLogs ? "Deployment" : "Pod") + " keeps filtered download separate from copy and full download", async (t) => {
    const actions = [];
    const view = logs(t, "запуск\n" + ESC + "[31mERROR" + ESC + "[0m\nготово\nerror 2", {
      deploymentLogs,
      query: "error",
      onCopy: () => actions.push("copy"),
      onDownloadVisible: (text) => actions.push(text),
      onDownloadFull: async () => actions.push("full"),
    });
    view.toggle(view.first(".logs-search-row input[type=checkbox]"));
    view.click(view.first('[aria-label="logs.copy"]'));
    const open = () => view.click(view.first('[aria-label="logs.download"]'));
    open();
    view.click(view.first(".logs-download-choice-actions button"));
    open();
    const full = view.all(".logs-download-choice-actions button")[1];
    assert.equal(full.textContent, deploymentLogs ? "logs.fullDeployment" : "logs.fullPod");
    await React.act(async () => full.click());
    assert.deepEqual(actions, ["copy", "ERROR\nerror 2", "full"]);
    assert.equal(view.all(".logs-download-choice").length, 0);
  });
}

test("appending 50 lines reuses 20,000 parsed lines and search results, including the open ANSI colour", () => {
  const raw = Array.from({ length: 20000 }, (_, i) => (i === 19999 ? ESC + "[31mошибка" : i + " ok"));
  const batch = Array.from({ length: 50 }, (_, i) => (i === 1 ? ESC + "[0mreset" : i === 2 ? "" : "ошибка " + i));
  const before = logSnapshot(raw.join("\n"));
  const search = createLogSearch("ошибка");
  const views = before.blocks.map(search);
  const after = appendLogs(before, batch);
  assert.equal(after.length, 20050);
  assert.equal(before.length, 20000);
  for (const [i, block] of before.blocks.entries()) {
    assert.equal(after.blocks[i], block);
    assert.equal(search(after.blocks[i]), views[i]);
  }
  assert.deepEqual(
    after.blocks.flatMap((b) => b.lines),
    ansi.parseAnsiLines([...raw, ...batch]),
  );
  assert.equal(
    after.blocks.map(search).reduce((n, b) => n + b.count, 0),
    49,
  );
  assert.equal(
    after.blocks.map(createLogSearch("ok")).reduce((n, b) => n + b.count, 0),
    19999,
  );
  assert.equal(logText(after), ansi.stripAnsi([...raw, ...batch].join("\n")));
  assert.equal(appendLogs(after, [""]).length, 20051);
  assert.equal(logSnapshot("fresh").blocks[0].lines[0].runs.length, 0);
});

test("search wraps across batches and downloads matching rows in original order", (t) => {
  const downloads = [];
  const first = logSnapshot("start\nERROR one");
  const history = appendLogs(appendLogs(first, ["no matches", ""]), ["error two", "finish"]);
  const view = logs(t, history, { query: "error", onDownloadVisible: (text) => downloads.push(text) });
  view.click(view.first('[aria-label="logs.previousMatch"]'));
  assert.equal(view.text(".match-counter"), "2/2");
  assert.equal(view.text(".log-line mark.is-current"), "error");
  view.toggle(view.first(".logs-search-row input[type=checkbox]"));
  assert.equal(view.text(".logs-output"), "ERROR one\nerror two");
  view.click(view.first('[aria-label="logs.nextMatch"]'));
  assert.equal(view.text(".log-line mark.is-current"), "ERROR");
  view.click(view.first('[aria-label="logs.download"]'));
  view.click(view.first(".logs-download-choice-actions button"));
  assert.deepEqual(downloads, ["ERROR one\nerror two"]);
});

test("history limits count UTF-8 bytes, preserve ANSI and stable row IDs, and release snapshots", (t) => {
  const { trimLogs } = loadComponent("utils/logHistory.ts");
  const raw = ["a".repeat(3000), "\x1b[31mred", "я", "🙂"];
  const all = logSnapshot(raw.join("\n"));
  assert.equal(all.bytes, Buffer.byteLength(raw.join("\n")) + 1);
  const tail = trimLogs(all, 3, 8);
  assert.equal(tail.removed, 2);
  assert.equal(tail.bytes, 8);
  assert.equal(tail.snapshot, undefined);
  assert.equal(logText(tail), "я\n🙂");
  assert.equal(tail.blocks[0].start, 2);
  const next = appendLogs(tail, ["ещё"]);
  assert.equal(next.blocks.at(-1).start, 4);
  assert.deepEqual(next.blocks.at(-1).lines[0].runs, ansi.parseAnsiLines([...raw, "ещё"]).at(-1).runs);
  const view = logs(t, tail, { query: "я" });
  assert.match(view.text(".log-retention-notice"), /logs.evicted 2/);
  assert.equal(view.text(".match-counter"), "0/1");
  assert.equal(view.text(".logs-output"), "я\n🙂");
  const none = trimLogs(logSnapshot("oversize"), 10, 3);
  assert.equal(none.length, 0);
  assert.equal(none.removed, 1);
  assert.equal(logText(appendLogs(none, ["ok"])), "ok");
});

test("global budget protects small sessions and releases their share on close", () => {
  const { LogBudget } = loadComponent("utils/logBudget.ts");
  const limits = { lines: 5000, sessionMiB: 4, totalMiB: 4 };
  const pool = new LogBudget(limits);
  const sessions = Array.from({ length: 3 }, () => pool.session());
  const changes = [0, 0, 0];
  const stop = sessions.map((s, i) => s.subscribe(() => changes[i]++));
  const lines = (n) => Array(n).fill("a".repeat(1023));
  const [small, left, right] = sessions;
  small.write(appendLogs(logSnapshot(""), lines(96)));
  left.write(appendLogs(logSnapshot(""), lines(4000)));
  right.write(appendLogs(logSnapshot(""), lines(4000)));
  assert.deepEqual(
    sessions.map((s) => s.read().length),
    [96, 2000, 2000],
  );
  assert.deepEqual(changes, [1, 2, 1]);
  assert.equal(
    sessions.reduce((sum, s) => sum + s.read().bytes, 0),
    4 * 1024 * 1024,
  );
  stop[2]();
  left.write((old) => appendLogs(old, lines(3000)));
  assert.equal(left.read().length, 4000);
  assert.equal(left.read().removed, 3000);
  pool.configure({ ...limits, lines: 600 });
  assert.equal(left.read().length, 600);
  assert.equal(left.read().blocks[0].start, 6400);
  assert.equal(small.read().length, 96);
  stop[0]();
  stop[1]();
});
