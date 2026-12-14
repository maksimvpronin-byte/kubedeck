import { tableKind } from "../../../shared/tableRows";
import type { TableStats, FullReason } from "../../../shared/tableDiagnostics";

// Only built-in tables. Bound history even if profiles are repeatedly imported.
export class TableCounters {
  private readonly totals = new Map<string, TableStats>();
  forTable(clusterId: string, resource: string) {
    if (!tableKind(resource)) return;
    const key = clusterId + "\0" + resource;
    let row = this.totals.get(key);
    if (!row) {
      if (this.totals.size >= 128) this.totals.delete(this.totals.keys().next().value!);
      row = { clusterId, resource, fallbackLists: 0, hits: 0, evictions: 0, recalculated: 0, lastRows: 0, full: 0, deltas: 0 };
      this.totals.set(key, row);
    }
    return row;
  }
  full(clusterId: string, resource: string, reason: FullReason) {
    const row = this.forTable(clusterId, resource);
    if (row) {
      row.full++;
      row.lastReason = reason;
    }
  }
  evicted = (entry: { clusterId: string; resource: string }) => {
    const row = this.forTable(entry.clusterId, entry.resource);
    if (row) row.evictions++;
  };
  status() {
    return [...this.totals.values()].map((row) => ({ ...row }));
  }
}
