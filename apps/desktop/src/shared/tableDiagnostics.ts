export type FullReason = "initial" | "missing" | "limit" | "identity" | "journal" | "resync" | "filter" | "format" | "evicted";
export interface SnapshotStats {
  full: number;
  deltas: number;
  evictions: number;
  lastReason?: FullReason;
  ageSeconds?: number;
  bytes: number;
}
export interface TableStats {
  clusterId: string;
  resource: string;
  fallbackLists: number;
  hits: number;
  evictions: number;
  recalculated: number;
  lastRows: number;
  full: number;
  deltas: number;
  lastReason?: FullReason;
}
