import { tableKind } from "../../shared/tableRows";
import type { ResourceCacheStatus, WatchStatus } from "../types";

// Never serialize a whole status response: it includes paths, command previews,
// event tails and user-controlled names. Cluster numbers are local to one copy.
export function tableReport(cache: ResourceCacheStatus, watch: WatchStatus, clusterId?: string) {
  const ids = new Map<string, number>();
  const cluster = (id: string) => {
    if (!ids.has(id)) ids.set(id, ids.size + 1);
    return ids.get(id);
  };
  const include = (row: { resource: string; clusterId: string }) => Boolean(tableKind(row.resource)) && (!clusterId || row.clusterId === clusterId);
  const number = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : 0);
  const reason = (value?: string) => (value && ["initial", "missing", "limit", "identity", "journal", "resync", "filter", "format", "evicted"].includes(value) ? value : undefined);
  return {
    gateway: (cache.tables ?? []).filter(include).map((row) => ({
      cluster: cluster(row.clusterId),
      resource: row.resource,
      fallbackLists: number(row.fallbackLists),
      hits: number(row.hits),
      evictions: number(row.evictions),
      recalculated: number(row.recalculated),
      lastRows: number(row.lastRows),
      full: number(row.full),
      deltas: number(row.deltas),
      lastReason: reason(row.lastReason),
    })),
    watches: watch.watches.filter(include).map((row) => ({
      cluster: cluster(row.clusterId),
      resource: row.resource,
      running: row.status === "running",
      subscribers: number(row.subscribers),
      events: number(row.cacheEvents),
      go: row.snapshot
        ? {
            full: number(row.snapshot.full),
            deltas: number(row.snapshot.deltas),
            lastReason: reason(row.snapshot.lastReason),
            ageSeconds: row.snapshot.ageSeconds === undefined ? undefined : number(row.snapshot.ageSeconds),
          }
        : undefined,
      gatewayBase: row.snapshot ? { bytes: number(row.snapshot.bytes), evictions: number(row.snapshot.evictions) } : undefined,
    })),
  };
}
