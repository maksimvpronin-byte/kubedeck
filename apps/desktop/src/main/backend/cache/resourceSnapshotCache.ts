import { type Footprint, payloadBytes, retainRevision } from "./revisionBudget";
import { TableCounters } from "./tableCounters";
import { TableRows } from "./tableRows";
import type { ResourceRow } from "../resources/normalizers";

export const RESOURCE_LIST_CACHE_TTL_SECONDS = 15;

export interface ResourceListResponse {
  items: ResourceRow[];
  rawCount: number;
  cached: boolean;
  cacheTtlSeconds: number;
  kind?: string;
}

interface CacheEntry extends Footprint {
  resource: string;
  namespace: string;
  value: ResourceListResponse;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  hits: number;
}

interface Invalidation {
  reason: string;
  at: number;
  clusterId?: string;
  cleared: number;
}

function cacheKey(clusterId: string, resource: string, namespace: string): string {
  return `${clusterId}\u0000${namespace}\u0000${resource.toLowerCase()}`;
}

export class ResourceSnapshotCache {
  private readonly counters = new TableCounters();
  private readonly tableRows = new TableRows(this.counters);
  recordFallback(clusterId: string, resource: string) {
    const row = this.counters.forTable(clusterId, resource);
    if (row) row.fallbackLists++;
  }
  recordRows(clusterId: string, resource: string, count: number) {
    const stats = this.counters.forTable(clusterId, resource);
    if (stats) {
      stats.lastRows = count;
      stats.recalculated += count;
    }
  }
  encodeRows(clusterId: string, resource: string, namespace: string, since: string, result: ResourceListResponse) {
    return this.tableRows.encode(clusterId, resource, namespace, since, result, this.now());
  }

  private readonly entries = new Map<string, CacheEntry>();
  private readonly invalidations: Invalidation[] = [];

  constructor(
    private readonly ttlSeconds = RESOURCE_LIST_CACHE_TTL_SECONDS,
    private readonly now: () => number = Date.now,
  ) {}

  get(clusterId: string, resource: string, namespace: string): ResourceListResponse | null {
    const key = cacheKey(clusterId, resource, namespace);
    const entry = this.entries.get(key);
    if (!entry) return null;

    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return null;
    }

    entry.hits += 1;
    const stats = this.counters.forTable(clusterId, resource);
    if (stats) stats.hits++;
    return {
      ...entry.value,
      cached: true,
      cacheTtlSeconds: this.ttlSeconds,
    };
  }

  set(
    clusterId: string,
    resource: string,
    namespace: string,
    response: Omit<ResourceListResponse, "cached" | "cacheTtlSeconds"> & Partial<Pick<ResourceListResponse, "cached" | "cacheTtlSeconds">>,
  ): ResourceListResponse {
    const now = this.now();
    const value: ResourceListResponse = {
      ...response,
      rawCount: response.rawCount,
      cached: false,
      cacheTtlSeconds: this.ttlSeconds,
    };

    // Entries are only ever dropped when somebody reads or lists them, and the
    // resource tables deliberately read live rather than cached, so an expired
    // snapshot of a few thousand rows would otherwise be held for the rest of
    // the session for every resource and namespace ever opened.
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
    }

    retainRevision(
      this.entries,
      cacheKey(clusterId, resource, namespace),
      {
        count: value.items.length,
        bytes: payloadBytes(value.items),
        clusterId,
        resource: resource.toLowerCase(),
        namespace,
        value,
        createdAt: now,
        updatedAt: now,
        expiresAt: now + this.ttlSeconds * 1000,
        hits: 0,
      },
      this.counters.evicted,
    );

    return value;
  }

  clearResource(clusterId: string, resource: string, namespace: string, reason = "watch.event"): number {
    const normalizedResource = resource.toLowerCase();
    if (reason !== "watch.event") this.tableRows.clear(clusterId, normalizedResource, namespace);
    let cleared = 0;
    for (const [key, entry] of this.entries) {
      if (entry.clusterId !== clusterId || entry.resource !== normalizedResource) continue;
      const namespaceMatches = namespace === "all" || entry.namespace === namespace || entry.namespace === "all";
      if (!namespaceMatches) continue;
      this.entries.delete(key);
      cleared += 1;
    }
    this.invalidations.push({
      reason,
      at: this.now() / 1000,
      clusterId,
      cleared,
    });
    if (this.invalidations.length > 50) {
      this.invalidations.splice(0, this.invalidations.length - 50);
    }
    return cleared;
  }

  clear(clusterId?: string, reason = "manual.clear"): number {
    this.tableRows.clear(clusterId);
    let cleared = 0;

    for (const [key, entry] of this.entries) {
      if (!clusterId || entry.clusterId === clusterId) {
        this.entries.delete(key);
        cleared += 1;
      }
    }

    this.invalidations.push({
      reason,
      at: this.now() / 1000,
      ...(clusterId ? { clusterId } : {}),
      cleared,
    });
    if (this.invalidations.length > 50) {
      this.invalidations.splice(0, this.invalidations.length - 50);
    }

    return cleared;
  }

  sweepExpired() {
    const now = this.now();
    this.tableRows.sweep(now);
    for (const [key, entry] of this.entries) if (entry.expiresAt <= now) this.entries.delete(key);
  }
  status() {
    this.sweepExpired();
    const now = this.now();
    const items = [];

    for (const entry of this.entries.values()) {
      items.push({
        clusterId: entry.clusterId,
        resource: entry.resource,
        namespace: entry.namespace,
        items: entry.value.items.length,
        rawCount: entry.value.rawCount,
        ageSeconds: Math.max(0, (now - entry.updatedAt) / 1000),
        ttlSeconds: this.ttlSeconds,
        hits: entry.hits,
      });
    }

    return {
      enabled: true,
      mode: "node-resource-list",
      entries: items.length,
      rowVersions: this.tableRows.size,
      tables: this.counters.status(),
      items,
      resourcePollingEnabled: true,
      discoveryCacheEnabled: true,
      resourceListCacheEnabled: true,
      resourceListTtlSeconds: this.ttlSeconds,
      lastInvalidations: this.invalidations.slice(-10),
      note: "Node resource-list snapshots use a 15-second read-through cache. " + "Cached reads verify cluster readiness before returning data.",
    };
  }
}
