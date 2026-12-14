import { createRoot } from "react-dom/client";
import { LogSession } from "../apps/desktop/src/renderer/components/LogSession";
import { openDetachedWindow } from "../apps/desktop/src/renderer/utils/detachedWindow";
import { LogBudget } from "../apps/desktop/src/renderer/utils/logBudget";

const sockets = new Map(),
  timers = new Set(),
  observers = new Set();
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
const sleep = window.setTimeout.bind(window);
const wait = (ms) => new Promise((resolve) => sleep(resolve, ms));
const check = (condition, message) => {
  if (!condition) throw Error(message);
};
const noop = () => {};
const t = (key) => key;
let lineLimit;
let sessions = [],
  stats;
const origin = performance.now.bind(performance);
async function until(test, message) {
  const limit = origin() + 10000;
  while (!test()) {
    if (origin() >= limit) throw Error(message + JSON.stringify(sessions.map((s) => [s.dock.querySelector(".logs-search span")?.textContent, s.pending.length, counters()])));
    await frame();
  }
}

// This module runs in a dedicated benchmark window. Count active resources
// without keeping references to closed sessions.
function instrument() {
  const cancel = window.clearTimeout.bind(window);
  window.setTimeout = (fn, ms, ...args) => {
    if (ms !== 60 && ![1000, 2000, 5000, 10000, 30000].includes(ms)) return sleep(fn, ms, ...args);
    const id = sleep(() => {
      timers.delete(id);
      fn(...args);
    }, ms);
    timers.add(id);
    return id;
  };
  window.clearTimeout = (id) => {
    timers.delete(id);
    cancel(id);
  };
  window.ResizeObserver = class extends ResizeObserver {
    observe(...args) {
      observers.add(this);
      super.observe(...args);
    }
    disconnect() {
      observers.delete(this);
      super.disconnect();
    }
  };
  window.WebSocket = class {
    static OPEN = 1;
    constructor(name) {
      check(!sockets.has(name), "duplicate socket");
      this.name = name;
      this.readyState = 0;
      sockets.set(name, this);
      queueMicrotask(() => {
        if (this.readyState === 0) {
          this.readyState = 1;
          this.onopen?.();
        }
      });
    }
    close() {
      this.readyState = 3;
      sockets.delete(this.name);
      this.onclose?.();
    }
  };
  window.kubedeck = {
    detachedWindowAction: (name, action) => {
      if (action === "close") sessions.find((s) => s.popup?.name === name)?.popup.document.defaultView?.close();
    },
  };
}
const api = { podLogs: async () => "initial snapshot", podLogsStreamUrl: (_cluster, _namespace, name) => name, parsePodLogsStreamMessage: JSON.parse };
function makeLine(name, i) {
  return name + " " + i + " запрос " + (i % 100 === 0 ? "x".repeat(1024) : "ok");
}
function emit(s, amount) {
  const lines = Array.from({ length: amount }, () => {
    const i = ++s.sent;
    const text = makeLine(s.name, i);
    return i % 5 ? text : "\x1b[32m" + text + "\x1b[0m";
  });
  const data = JSON.stringify({ type: "lines", lines });
  s.pending.push({ at: origin(), end: s.sent });
  sockets.get(s.name).onmessage({ data });
}
function monitor(s) {
  const counter = s.dock.querySelector(".logs-search span");
  const read = () => {
    const count = parseInt(counter.textContent, 10) + Number(counter.dataset.removed);
    while (s.pending.length && s.pending[0].end <= count) {
      const item = s.pending.shift();
      s.latencies.push(origin() - item.at);
    }
  };
  const observer = new MutationObserver(read);
  observer.observe(counter, { attributes: true, childList: true, characterData: true, subtree: true });
  s.stop = () => observer.disconnect();
}
async function open(count, size, limit = 100000) {
  lineLimit = limit;
  const budget = new LogBudget({ lines: limit, sessionMiB: 32, totalMiB: 128 });
  check(!sessions.length, "previous sessions still mounted");
  for (let i = 0; i < count; i++) {
    const name = "pod-" + i;
    const popup = i === 2 ? openDetachedWindow(name, "logs") : undefined;
    if (i === 2) {
      check(popup, "popup blocked");
      await popup.stylesReady;
    }
    const dock = popup?.document.body ?? document.body.appendChild(document.createElement("div"));
    dock.style.height = "700px";
    if (i === 1) dock.style.display = "none";
    const root = createRoot(document.createElement("div"));
    const target = { id: name, clusterId: "local", resource: "pods", row: { name, uid: name, namespace: "default", containers: ["app"] } };
    sessions.push({ budget, name, root, dock, popup, sent: 0, pending: [], latencies: [] });
    root.render(<LogSession budget={budget} api={api} target={target} dock={popup ? undefined : dock} popup={popup} title={name} onClose={noop} onPreferencesChange={noop} t={t} />);
  }
  await until(() => sessions.every((s) => s.dock.querySelector(".logs-output")?.textContent === "initial snapshot"), "mount");
  for (const s of sessions) {
    const label = Array.from(s.dock.querySelectorAll("label")).find((l) => l.textContent === "logs.follow");
    label.querySelector("input").click();
  }
  await until(() => sockets.size === count && [...sockets.values()].every((s) => s.readyState === 1), "follow sockets");
  for (const s of sessions) {
    monitor(s);
    for (let i = 0; i < size; i += 1000) emit(s, Math.min(1000, size - i));
  }

  await until(() => sessions.every((s) => !s.pending.length), "initial tail");
  for (const s of sessions) s.latencies = [];
  await frame();
  check(sockets.size === count && observers.size === count, "incomplete session");
  return counters();
}
function counters() {
  return { sockets: sockets.size, timers: timers.size, observers: observers.size };
}
async function close(retry = false) {
  for (const s of sessions) {
    s.stop();
    // Unmount while a flush is pending, including a scheduled retry.
    emit(s, 1);
    if (retry) sockets.get(s.name).close();
    check(timers.size === (retry ? 2 : 1), "missing pending flush or reconnect timer");
    s.root.unmount();
    if (!s.popup) s.dock.remove();
  }
  sessions = [];
  await frame();
  const remaining = counters();
  check(
    Object.values(remaining).every((n) => !n),
    "resources still active " + JSON.stringify(remaining),
  );
  return remaining;
}
async function verify(s) {
  const win = s.dock.ownerDocument.defaultView;
  let blob;
  const create = win.URL.createObjectURL;
  const click = win.HTMLAnchorElement.prototype.click;
  try {
    win.URL.createObjectURL = (value) => {
      blob = value;
      return create.call(win.URL, value);
    };
    win.HTMLAnchorElement.prototype.click = noop;
    s.dock.querySelector('[aria-label="logs.download"]').click();
    await frame();
    s.dock.querySelector(".logs-download-choice-actions button").click();
    await frame();
    const rows = (await blob.text()).split("\n");
    const removed = Math.max(0, s.sent - lineLimit);
    check(Number(s.dock.querySelector(".logs-search span").dataset.removed) === removed, "wrong eviction count");
    check(Boolean(s.dock.querySelector(".log-retention-notice")) === Boolean(removed), "retention notice");
    check(rows.length === s.sent - removed, "incorrect export length");
    for (let i = 0; i < rows.length; i++) check(rows[i] === makeLine(s.name, removed + i + 1), "incorrect line " + (i + 1));
    return rows.length;
  } finally {
    win.URL.createObjectURL = create;
    win.HTMLAnchorElement.prototype.click = click;
  }
}
async function stream() {
  const frames = [],
    late = [];
  let current = 0,
    running = true;
  if (lineLimit === 100000) {
    sessions[0].dock.querySelector(".logs-output").scrollTop = 900000;
    await frame();
    await frame();
  }
  let previous = await frame();
  function scroll(now) {
    frames.push(now - previous);
    previous = now;
    if (!running) return;
    const pane = sessions[current].dock.querySelector(".logs-output");
    pane.scrollTop = (pane.scrollTop + 90) % (pane.scrollHeight - pane.clientHeight);
    requestAnimationFrame(scroll);
  }
  requestAnimationFrame(scroll);
  let searchChecks = 0;
  const start = origin();
  for (let i = 0; i < 100; i++) {
    const due = start + 60 * (i + 1);
    await wait(Math.max(0, due - origin()));
    late.push(origin() - due);
    for (const s of sessions) emit(s, 50);
    if (i === 30 && lineLimit === 100000) {
      const pane = sessions[current].dock.querySelector(".logs-output");
      const anchor = Array.from(pane.querySelectorAll(".log-line")).find((node) => node.getBoundingClientRect().top >= pane.getBoundingClientRect().top + 20);
      check(anchor, "reading anchor");
      const before = anchor.getBoundingClientRect().top;
      running = false;
      await until(() => sessions.every((s) => !s.pending.length), "trim while reading");
      await frame();
      const retained = Array.from(pane.querySelectorAll(".log-line")).find((node) => node.textContent === anchor.textContent);
      check(
        retained && Math.abs(retained.getBoundingClientRect().top - before) < 2,
        "reading position lost " + JSON.stringify([before, retained?.getBoundingClientRect().top, pane.scrollTop, anchor.textContent?.slice(0, 20)]),
      );
      previous = await frame();
      running = true;
      requestAnimationFrame(scroll);
    }
    if (sessions.length > 1 && (i === 30 || i === 70)) {
      sessions[current].dock.style.display = "none";
      current = 1 - current;
      sessions[current].dock.style.display = "";
    }
    if (i === 18 || i === 48) {
      check(sessions[current].dock.querySelector(".match-counter").textContent.startsWith("0/") && sessions[current].dock.querySelector(".match-counter").textContent !== "0/0", "search missing");
      searchChecks++;
    }
    if ([10, 20, 40, 50].includes(i)) {
      const input = sessions[current].dock.querySelector(".logs-search input");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, i === 10 || i === 40 ? "123" : "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
  running = false;
  await frame();
  await until(() => sessions.every((s) => !s.pending.length), "final flush");
  const results = [];
  for (const s of sessions) {
    if (!s.popup) s.dock.style.display = "";
    const pane = s.dock.querySelector(".logs-output");
    pane.scrollTop = pane.scrollHeight;
    await until(() => pane.lastElementChild?.textContent === makeLine(s.name, s.sent), "last row missing " + s.name);
    for (const node of pane.querySelectorAll(".log-line")) {
      check(node.textContent.trimEnd() === makeLine(s.name, Math.max(0, s.sent - lineLimit) + Number(node.dataset.logRow) + 1), "wrong visible line");
    }
  }
  for (const s of sessions) {
    check(s.latencies.length === 100, "missing latency sample");
    results.push({ name: s.name, lines: await verify(s), deliveryMs: stats(s.latencies) });
  }
  if (lineLimit === 100000) {
    const s = sessions[0];
    const pane = s.dock.querySelector(".logs-output");
    pane.scrollTop = pane.scrollHeight - 18000;
    await frame();
    await frame();
    await frame();
    const anchor = Array.from(pane.querySelectorAll(".log-line")).find((node) => node.getBoundingClientRect().top >= pane.getBoundingClientRect().top + 20);
    const before = anchor.getBoundingClientRect().top;
    s.budget.configure({ lines: 10000, sessionMiB: 32, totalMiB: 128 });
    await frame();
    await frame();
    await frame();
    const retained = Array.from(pane.querySelectorAll(".log-line")).find((node) => node.textContent === anchor.textContent);
    check(retained && Math.abs(retained.getBoundingClientRect().top - before) < 2, "reading position lost on settings change");
    check(
      sessions.every((session) => session.dock.querySelector(".logs-search span").dataset.removed === "95000"),
      "settings not applied across windows",
    );
  }
  return { searchChecks, frames: frames.length, frameMs: stats(frames), generatorMs: stats(late), sessions: results };
}
export function installSessions(summary) {
  stats = summary;
  instrument();
  window.bench = { open, close, stream };
}
