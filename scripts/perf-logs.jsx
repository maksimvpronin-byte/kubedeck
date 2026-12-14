import React from "react";
import { createRoot } from "react-dom/client";
import { LogsTab } from "../apps/desktop/src/renderer/components/LogsTab";
import { appendLogs, logSnapshot } from "../apps/desktop/src/renderer/utils/logHistory";
import "../apps/desktop/src/renderer/styles/tokens.css";
import "../apps/desktop/src/renderer/styles/base.css";
import "../apps/desktop/src/renderer/styles/drawer.css";

const root = createRoot(document.getElementById("root"));
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
const identity = (x) => x;
const ignore = () => {};
function Probe({ content, done }) {
  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState(false);
  React.useLayoutEffect(() => {
    done();
  }, [done]);
  return (
    <LogsTab
      content={content}
      query={query}
      filterMatches={filter}
      onDownloadVisible={(text) => {
        window.downloaded = text;
      }}
      tail={500}
      containers={["app"]}
      selectedContainer="app"
      follow
      onFollowChange={ignore}
      onPreviousChange={ignore}
      onTimestampsChange={ignore}
      onFilterMatchesChange={setFilter}
      onQueryChange={setQuery}
      t={identity}
    />
  );
}
function render(content) {
  return new Promise((resolve) => root.render(<Probe content={content} done={resolve} />));
}
function line(n) {
  const level = n % 5 ? "INFO" : "\x1b[31mERROR\x1b[0m";
  return n + " " + level + " запрос /api/status " + (n % 100 ? "ok" : "x".repeat(1024));
}
function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p) => +sorted[Math.ceil(p * sorted.length) - 1].toFixed(2);
  return { median: at(0.5), p95: at(0.95), max: at(1) };
}
const style = document.createElement("style");
style.textContent = ".logs-viewer{height:700px;display:flex;flex-direction:column}";
document.head.append(style);
window.runLogs = async ({ size, batch, period, warmup, iterations }) => {
  let content = logSnapshot(Array.from({ length: size }, (_, i) => line(i + 1)).join("\n"));
  await render(content);
  const output = document.querySelector(".logs-output");
  const batches = Array.from({ length: warmup + iterations }, (_, i) => Array.from({ length: batch }, (_, j) => line(size + i * batch + j + 1)));
  for (let i = 0; i < warmup; i++) {
    content = appendLogs(content, batches[i]);
    await render(content);
    await frame();
  }
  const gaps = [],
    latency = [],
    late = [],
    lag = [];
  let previous = await frame(),
    running = true;
  function tick(now) {
    gaps.push(now - previous);
    previous = now;
    if (running) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  const start = performance.now();
  // Keep the original deadlines even when the previous commit runs late.
  for (let i = 0; i < iterations; i++) {
    const due = start + (i + 1) * period;
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, due - performance.now())));
    const received = performance.now();
    content = appendLogs(content, batches[warmup + i]);
    await render(content);
    const expected = size + (warmup + i + 1) * batch;
    const last = output.lastElementChild;
    if (!last.textContent.startsWith(expected + " ") || output.clientHeight <= 0 || output.scrollHeight - output.scrollTop - output.clientHeight > 2) throw Error("Follow missed line " + expected);
    const committed = performance.now();
    latency.push(committed - received);
    late.push(received - due);
    lag.push(committed - due);
  }
  running = false;
  await frame();
  return {
    domMs: stats(latency),
    frameMs: stats(gaps),
    generatorMs: stats(late),
    lagMs: stats(lag),
    frames: gaps.length,
    rows: output.querySelectorAll(".log-line").length,
    lastLine: size + (warmup + iterations) * batch,
  };
};

// Use Chromium's own hit testing and selection rather than constructing a Range to select text.
window.selectionPoints = async () => {
  await render(logSnapshot("alpha 123\nbeta 456\ngamma 789"));
  await frame();
  const lines = document.querySelectorAll(".log-line");
  const point = (node, end) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const box = range.getClientRects()[0];
    return { x: end ? box.right - 1 : box.left + 1, y: box.top + box.height / 2 };
  };
  return [point(lines[0], false), point(lines[2], true)];
};

const settle = async () => {
  await frame();
  await frame();
  await frame();
};
const output = () => document.querySelector(".logs-output");
const assert = (ok, message) => {
  if (!ok) {
    console.error(message);
    throw Error(message);
  }
};
let history;
window.checkLogWindow = async () => {
  const raw = Array.from({ length: 100000 }, (_, i) => "line " + i);
  raw[70000] = "x".repeat(1024) + "target";
  history = logSnapshot(raw.join("\n"));
  await render(history);
  await settle();
  const pane = output();
  const scroll = async (top) => {
    pane.scrollTop = top;
    await settle();
  };
  await scroll(0);
  assert(pane.firstElementChild.textContent === "line 0\n", "First row");
  await scroll(450000);
  const top = pane.scrollTop;
  history = appendLogs(history, ["tail"]);
  await render(history);
  await settle();
  assert(pane.scrollTop === top, "Scrolled reader moved");
  await scroll(pane.scrollHeight);
  history = appendLogs(history, ["newest"]);
  await render(history);
  await settle();
  assert(pane.lastElementChild.textContent === "newest" && pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 2, "Follow did not resume");
  const viewer = document.querySelector(".logs-viewer");
  viewer.style.height = "370px";
  await settle();
  assert(pane.lastElementChild.textContent === "newest" && pane.querySelectorAll(".log-line").length < 40, "Resize");
  const input = document.querySelector(".logs-search input");
  const type = async (text) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
  };
  await type("target");
  document.querySelector('[aria-label="logs.nextMatch"]').click();
  await settle();
  const mark = pane.querySelector("mark.is-current")?.getBoundingClientRect();
  const box = pane.getBoundingClientRect();
  assert(mark && mark.left >= box.left && mark.right <= box.right && mark.top >= box.top && mark.bottom <= box.bottom, "Offscreen search");
  const left = pane.scrollLeft;
  await scroll(0);
  assert(left > 0 && pane.scrollLeft === left, "Lost horizontal position");
  document.querySelector('[aria-label="logs.nextMatch"]').click();
  await settle();
  assert(pane.querySelector("mark.is-current"), "Return to single match");
  await type("line ");
  const filter = document.querySelector(".logs-search-row input[type=checkbox]");
  filter.click();
  await settle();
  document.querySelector('[aria-label="logs.download"]').click();
  await settle();
  document.querySelector(".logs-download-choice-actions button").click();
  await settle();
  assert(window.downloaded === raw.filter((x) => x.startsWith("line ")).join("\n"), "Filtered download");
  filter.click();
  await type("");
  pane.scrollLeft = 0;
  viewer.style.height = "700px";
  await scroll(0);
  getSelection().removeAllRanges();
  return window.dragPoint(0, false);
};
window.dragPoint = async (i, end) => {
  const pane = output();
  if (i) {
    pane.scrollTop = i * 18 - 200;
    await settle();
  }
  const line = pane.querySelector('[data-log-row="' + i + '"]');
  assert(line && pane.querySelectorAll(".log-line").length < 85, "Window bounds");
  const range = document.createRange();
  range.selectNodeContents(line);
  const box = range.getClientRects()[0];
  return { x: end ? box.right - 1 : box.left + 1, y: box.top + box.height / 2 };
};
window.checkCopy = () => {
  const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: new DataTransfer() });
  output().dispatchEvent(event);
  const copied = event.clipboardData.getData("text/plain");
  assert(copied === Array.from({ length: 201 }, (_, i) => "line " + i).join("\n"), "Copy across windows: " + copied.length + " chars");
  return true;
};

window.checkZoom = async () => {
  getSelection().removeAllRanges();
  await settle();
  const pane = output();
  pane.scrollTop = pane.scrollHeight;
  await settle();
  assert(pane.lastElementChild.textContent === "newest", "Zoomed tail");
  pane.scrollTop = 0;
  await settle();
  assert(pane.firstElementChild.textContent === "line 0\n", "Zoomed first line");
};

window.startSessions = async () => {
  const { installSessions } = await import("./perf-log-sessions");
  installSessions(stats);
};
