import React from "react";
import { createRoot } from "react-dom/client";
import { ResourceTable } from "../apps/desktop/src/renderer/components/ResourceTable";
import { createWatchRefreshCoalescer } from "../apps/desktop/src/renderer/hooks/useResourceWatch";
import { buildResourceTableColumns } from "../apps/desktop/src/renderer/utils/resourceTableColumns";
import { applyTableParts, tableParts } from "../apps/desktop/src/shared/tableRows";
import "../apps/desktop/src/renderer/styles/tokens.css";
import "../apps/desktop/src/renderer/styles/base.css";
import "../apps/desktop/src/renderer/styles/resource-table.css";

const root = createRoot(document.getElementById("root"));
const columns = buildResourceTableColumns((key) => key).pods;
const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(performance.now())));
function Table({ rows, commit }) {
  React.useLayoutEffect(commit, [commit]);
  return <ResourceTable columns={columns} title="Pods" rows={rows} loading={false} onRefresh={() => {}} stateKey="pods" filterLabel="Filter" refreshLabel="Refresh" />;
}
window.measureFrames = async (events, baseline = true) => {
  const results = [];
  for (const mode of ["full", "one"]) {
    let rows = fixtureRows();
    const samples = [];
    for (let i = 0; i < 35; i++) {
      const phase = i % 2 ? "Running" : "Pending";
      const next = { ...rows[0], phase, status: phase };
      const updated = [next, ...rows.slice(1)];
      const base = { items: rows, scope: "pods", revision: String(i) };
      const wire = JSON.stringify(
        mode === "full" ? updated : { scope: "pods", revision: String(i + 1), baseRevision: base.revision, rawCount: rows.length, parts: tableParts(rows, updated, Object.is) },
      );
      await frame();
      window.rowRenders = 0;
      const event = performance.now();
      if (events)
        await new Promise((resolve) => {
          const queue = createWatchRefreshCoalescer(
            resolve,
            (fn, ms) => window.setTimeout(fn, ms),
            (id) => window.clearTimeout(id),
            () => performance.now(),
            baseline ? {} : { debounceMs: 320 },
          );
          queue.requestRefresh();
        });
      const start = performance.now();
      const items = JSON.parse(wire);
      rows = mode === "full" ? items : applyTableParts(base, items);
      await new Promise((resolve) =>
        root.render(
          <Table
            rows={rows}
            commit={() => {
              resolve();
            }}
          />,
        ),
      );
      const commit = performance.now() - start;
      if (!document.querySelector("tbody tr:not(.virtual-spacer)").textContent.includes(phase)) throw Error("Missing phase");
      const elapsed = (await frame()) - start;
      if (i >= 5) {
        if (!window.rowRenders || (mode === "one" && window.rowRenders !== 1)) throw Error("Unexpected row renders " + window.rowRenders);
        samples.push({ debounce: start - event, eventToDom: start - event + commit, commit, elapsed, renders: window.rowRenders });
      }
    }
    const p95 = (field) => samples.map((s) => s[field]).sort((a, b) => a - b)[28];
    results.push({ mode, ...(events ? { debounceP95: p95("debounce"), eventToDomP95: p95("eventToDom") } : {}), rowsP95: p95("renders"), commitP95: p95("commit"), frameP95: p95("elapsed") });
  }
  return results;
};

const fixtureRows = () =>
  Array.from({ length: 300 }, (_, i) => ({
    uid: "id-" + i,
    name: "pod-" + String(i).padStart(3, "0"),
    namespace: "default",
    phase: "Running",
    status: "Running",
    node: "local",
    ready: "1/1",
    restarts: 0,
  }));

window.mountTable = async () => {
  await new Promise((resolve) =>
    root.render(
      <Table
        rows={fixtureRows()}
        commit={() => {
          resolve();
        }}
      />,
    ),
  );
  await frame();
  if (!document.querySelector("tbody")) throw Error("Missing table");
};
window.closeTable = async () => {
  root.render(null);
  await frame();
  await frame();
  if (document.querySelector("tbody")) throw Error("Table still mounted");
};
