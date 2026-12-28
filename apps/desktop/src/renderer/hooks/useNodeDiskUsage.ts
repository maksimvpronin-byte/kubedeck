import { useCallback, useRef, useLayoutEffect } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { ApiClient } from "../api";
import type { Cluster, ResourceRow } from "../types";

const NODE_DISK_CONCURRENCY = 12;
// Matches the backend cache window: node filesystems fill over hours, and a
// shorter window only buys a kubelet round trip per node on every visit.
const NODE_DISK_CACHE_TTL_MS = 300_000;
const NODE_DISK_RETRY_MS = 30_000;

// Each reading replaces the entire previous sample, including missing fields.
// Otherwise a failed refresh leaves the old percent and tooltip on screen.
function diskSample(name: string, data?: ResourceRow): ResourceRow {
  return {
    uid: "",
    name,
    diskLoading: false,
    diskMetricsUnavailable: !data,
    diskUsage: data?.diskUsage,
    diskUsageRaw: data?.diskUsageRaw,
    diskAvailable: data?.diskAvailable,
    diskAvailableRaw: data?.diskAvailableRaw,
    diskObservedCapacity: data?.diskObservedCapacity,
    diskObservedCapacityRaw: data?.diskObservedCapacityRaw,
    diskUsagePercent: data?.diskUsagePercent,
  };
}

interface Options {
  api: Pick<ApiClient, "resourceMetrics"> | null;
  activeCluster: Cluster | null;
  resourceTab: string;
  setRows: Dispatch<SetStateAction<Record<string, ResourceRow[]>>>;
}

export function useNodeDiskUsage({ api, activeCluster, resourceTab, setRows }: Options) {
  const nodeDiskCacheRef = useRef(new Map<string, { at: number; data: ResourceRow }>());
  const nodeDiskPendingRef = useRef(new Set<string>());
  const activeClusterIdRef = useRef<string | null>(null);
  activeClusterIdRef.current = activeCluster?.id ?? null;

  const scope = useRef(new AbortController());
  useLayoutEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    return () => {
      controller.abort();
      nodeDiskPendingRef.current.clear();
    };
  }, [api, activeCluster?.id, resourceTab]);
  const loadVisibleNodeDisk = useCallback(
    (visibleRows: ResourceRow[]) => {
      if (!api || !activeCluster || resourceTab !== "nodes" || activeClusterIdRef.current !== activeCluster.id) return;
      const clusterId = activeCluster.id;
      const { signal } = scope.current;
      const now = Date.now();
      // Readings still fresh in the cache. Applied together below: a setRows per
      // node re-rendered the whole table once for every cached node in view.
      const fromCache = new Map<string, ResourceRow>();
      const queue = visibleRows.filter((row) => {
        const key = `${clusterId}:${String(row.uid || row.name)}`;
        const cached = nodeDiskCacheRef.current.get(key);
        if (cached && now - cached.at < (cached.data.diskMetricsUnavailable ? NODE_DISK_RETRY_MS : NODE_DISK_CACHE_TTL_MS)) {
          if (Object.keys(cached.data).some((field) => field !== "name" && field !== "uid" && row[field] !== cached.data[field])) fromCache.set(String(row.uid || row.name), cached.data);
          return false;
        }
        if (nodeDiskPendingRef.current.has(key)) return false;
        nodeDiskPendingRef.current.add(key);
        return true;
      });
      if (fromCache.size) {
        setRows((current) => ({
          ...current,
          nodes: (current.nodes ?? []).map((item) => {
            const cached = fromCache.get(String(item.uid || item.name));
            return cached ? { ...item, ...cached, uid: item.uid, name: item.name } : item;
          }),
        }));
      }
      if (!queue.length) return;

      const queuedKeys = new Set(queue.map((row) => String(row.uid || row.name)));
      setRows((current) => ({
        ...current,
        nodes: (current.nodes ?? []).map((row) => (queuedKeys.has(String(row.uid || row.name)) ? { ...row, diskLoading: true } : row)),
      }));

      let index = 0;
      const rowUpdates = new Map<string, ResourceRow>();
      let flushHandle: number | null = null;
      // One setRows per node meant one full table re-render per node, on top of
      // the per-node request. Updates are coalesced into a single frame so a
      // wide cluster paints its disk bars in batches instead of row by row.
      const flush = () => {
        flushHandle = null;
        if (signal.aborted || !rowUpdates.size || activeClusterIdRef.current !== clusterId) return;
        const updates = new Map(rowUpdates);
        rowUpdates.clear();
        setRows((current) => ({
          ...current,
          nodes: (current.nodes ?? []).map((item) => {
            const update = updates.get(String(item.uid || item.name));
            return update ? { ...item, ...update, uid: item.uid, name: item.name } : item;
          }),
        }));
      };
      const scheduleUpdate = (identity: string, patch: ResourceRow) => {
        rowUpdates.set(identity, patch);
        if (flushHandle === null) flushHandle = window.setTimeout(flush, 0);
      };

      const worker = async () => {
        while (!signal.aborted && index < queue.length) {
          const row = queue[index++];
          const identity = String(row.uid || row.name);
          const cacheKey = `${clusterId}:${identity}`;
          let sample: ResourceRow;
          try {
            const data = await api.resourceMetrics(clusterId, "nodes", "_cluster", String(row.name), signal, row.uid);
            sample = diskSample(row.name, data);
          } catch {
            sample = diskSample(row.name);
          } finally {
            if (!signal.aborted) nodeDiskPendingRef.current.delete(cacheKey);
          }
          if (signal.aborted) return;
          nodeDiskCacheRef.current.set(cacheKey, { at: Date.now(), data: sample });
          if (activeClusterIdRef.current === clusterId) scheduleUpdate(identity, sample);
        }
      };
      // Each node costs its own `kubectl get --raw .../stats/summary` process, so
      // two workers made a cluster with many nodes fill its disk bars in long
      // sequential rounds. The backend already fans out to six.
      void Promise.all(Array.from({ length: Math.min(NODE_DISK_CONCURRENCY, queue.length) }, worker));
    },
    [activeCluster, api, resourceTab, setRows],
  );

  return { loadVisibleNodeDisk };
}
