import { type Footprint, payloadBytes, MAX_REVISION_ITEMS, retainRevision } from "./revisionBudget";
import { TableCounters } from "./tableCounters";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { tableKind, tableParts } from "../../../shared/tableRows";
import type { ResourceListResponse } from "./resourceSnapshotCache";

// Invalidated table entries cannot answer reads. Keep a few previous
// versions solely to encode a fresh result for independent windows.
export class TableRows {
  constructor(private readonly counters = new TableCounters()) {}
  private readonly versions = new Map<string, Footprint & { resource: string; namespace: string; expires: number; items: ResourceListResponse["items"] }>();
  get size() {
    return this.versions.size;
  }
  sweep(now: number) {
    for (const [id, value] of this.versions) if (value.expires <= now) this.versions.delete(id);
  }
  clear(clusterId?: string, resource?: string, namespace = "all") {
    for (const [key, value] of this.versions) {
      if ((!resource || value.resource === resource) && (!clusterId || value.clusterId === clusterId) && (namespace === "all" || value.namespace === "all" || value.namespace === namespace))
        this.versions.delete(key);
    }
  }
  encode(clusterId: string, resource: string, namespace: string, since: string, result: ResourceListResponse, now: number) {
    const { items } = result;
    if (
      !tableKind(resource) ||
      items.length > MAX_REVISION_ITEMS ||
      items.length !== result.rawCount ||
      items.some((row) => !row.uid || typeof row.uid !== "string") ||
      new Set(items.map((row) => row.uid)).size !== items.length
    ) {
      this.counters.full(clusterId, resource, items.length > MAX_REVISION_ITEMS ? "limit" : "identity");
      return result;
    }
    this.sweep(now);
    const base = this.versions.get(since);
    if (base?.clusterId === clusterId && base.resource === resource && base.namespace === namespace) this.versions.delete(since);
    const revision = randomUUID();
    const scope = JSON.stringify([clusterId, resource, namespace]);
    if (
      !retainRevision(
        this.versions,
        revision,
        { clusterId, resource, namespace, expires: now + result.cacheTtlSeconds * 1000, items, count: items.length, bytes: payloadBytes(items) },
        this.counters.evicted,
      )
    ) {
      this.counters.full(clusterId, resource, "limit");
      return result;
    }
    if (!base || base.resource !== resource || base.clusterId !== clusterId || base.namespace !== namespace) {
      this.counters.full(clusterId, resource, since ? "missing" : "initial");
      return { ...result, scope, revision };
    }
    this.counters.forTable(clusterId, resource)!.deltas++;
    const parts = tableParts(base.items, items, (a, b) => a === b || isDeepStrictEqual(a, b));
    return { kind: "TableRowsV1", scope, revision, baseRevision: since, rawCount: result.rawCount, parts };
  }
}
