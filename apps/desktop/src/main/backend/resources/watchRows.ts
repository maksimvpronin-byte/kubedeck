import { isTableSnapshot } from "../clusterClient/watchSnapshot";
import { normalizeResourceItems, type ResourceRow } from "./normalizers";

// Keys come from mergeWatchSnapshot. Unchanged objects survive a journal
// delta, but never cross watch IDs, full reads or connection generations.
const summaries = new WeakMap<object, ResourceRow>();

export function normalizeWatchRows(resource: string, items: object[]) {
  const changed = items.filter((item) => !summaries.has(item));
  if (changed.length) {
    const rows = normalizeResourceItems(resource, changed);
    changed.forEach((item, i) => summaries.set(item, rows[i]));
  }
  return { rows: items.map((item) => summaries.get(item)!), recalculated: changed.length };
}

// Overview and Problems only read these summaries. Usage belongs to the
// table, which enriches its own array with separate measured rows.
export function panelRows(resource: string, items: unknown[]) {
  if (!isTableSnapshot(resource, items)) return normalizeResourceItems(resource, items);
  const { rows } = normalizeWatchRows(resource, items);
  // Overview mutates Node rows when adding disk and usage samples.
  return resource === "nodes" ? rows.map((row) => ({ ...row })) : rows;
}
