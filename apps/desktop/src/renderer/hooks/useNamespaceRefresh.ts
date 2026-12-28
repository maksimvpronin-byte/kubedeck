import { useCallback, useEffect, useRef, useState } from "react";
import { namespaceExclusions } from "../../shared/namespaceScope";
import type { ApiClient } from "../api";
import type { ErrorInfo, Settings } from "../types";
import { asErrorInfo, isAbortError } from "../utils/errors";
import { arraysEqual, normalizeNamespaceSelection } from "../utils/kubeResources";
import { type NamespaceUsage, rememberNamespaceUsage } from "../utils/namespaceUsage";
import { pageHidden } from "../utils/pageVisibility";
import { getAutoRefreshIntervalSeconds } from "../utils/refresh";

const NAMESPACE_REFRESH_FLOOR_SECONDS = 60;

export type ClusterNamespaceSelections = Record<string, string[]>;

// A stable identity, so a cluster without recorded usage does not hand the
// selector a new object on every render.
const EMPTY_NAMESPACE_USAGE: NamespaceUsage = {};

export function normalizeClusterNamespaceSelections(value: unknown): ClusterNamespaceSelections {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: ClusterNamespaceSelections = {};
  for (const [clusterId, selection] of Object.entries(value)) {
    if (!clusterId || !Array.isArray(selection)) continue;
    const normalized = normalizeNamespaceSelection(selection).filter((item) => item !== "_cluster");
    if (normalized.length) result[clusterId] = normalized;
  }
  return result;
}

export function rememberedNamespacesForCluster(selections: ClusterNamespaceSelections, clusterId?: string) {
  if (!clusterId) return ["all"];
  const selection = normalizeNamespaceSelection(selections[clusterId] ?? []).filter((item) => item !== "_cluster");
  return selection.length ? selection : ["all"];
}

export function reconcileClusterNamespaceSelection(selection: string[], availableNamespaces: string[]) {
  const normalized = normalizeNamespaceSelection(selection).filter((item) => item !== "_cluster");
  if (!normalized.length || normalized.includes("all")) return ["all"];
  if (namespaceExclusions(normalized).length) return normalized;
  // An empty response can be transient while a cluster reconnects. Keep the
  // remembered scope until an authoritative non-empty list is available.
  if (!availableNamespaces.length) return normalized;
  const existing = normalized.filter((item) => availableNamespaces.includes(item === "=all" ? "all" : item));
  return existing.length ? existing : ["all"];
}

interface UseNamespaceRefreshOptions {
  api: Pick<ApiClient, "namespaces"> | null;
  activeClusterId?: string;
  settings?: Settings;
  initialSelectedNamespaces: string[];
  initialSelectedNamespacesByClusterId?: unknown;
  onError: (error: ErrorInfo) => void;
}

export function useNamespaceRefresh({ api, activeClusterId, settings, initialSelectedNamespaces, initialSelectedNamespacesByClusterId, onError }: UseNamespaceRefreshOptions) {
  const [namespaces, setNamespaces] = useState<string[]>([]);
  const [selectedNamespaces, setSelectedNamespaces] = useState<string[]>(initialSelectedNamespaces);
  const [selectedNamespacesByClusterId, setSelectedNamespacesByClusterId] = useState<ClusterNamespaceSelections>(() => normalizeClusterNamespaceSelections(initialSelectedNamespacesByClusterId));
  const [namespaceUsageByClusterId, setNamespaceUsageByClusterId] = useState<Record<string, NamespaceUsage>>({});
  const selectionsRef = useRef(selectedNamespacesByClusterId);
  const usageRef = useRef(namespaceUsageByClusterId);
  const selectedNamespacesRef = useRef(selectedNamespaces);
  usageRef.current = namespaceUsageByClusterId;
  const namespaceLoadAbortRef = useRef<AbortController | null>(null);
  const namespaceLoadSeqRef = useRef(0);
  const namespaceLoadClusterRef = useRef<string | null>(null);
  selectedNamespacesRef.current = selectedNamespaces;

  useEffect(() => {
    selectionsRef.current = selectedNamespacesByClusterId;
  }, [selectedNamespacesByClusterId]);

  const rememberClusterSelection = useCallback((clusterId: string, selection: string[]) => {
    const normalized = normalizeNamespaceSelection(selection).filter((item) => item !== "_cluster");
    const nextSelection = normalized.length ? normalized : ["all"];
    const current = selectionsRef.current;
    if (arraysEqual(current[clusterId] ?? [], nextSelection)) return nextSelection;
    const next = { ...current, [clusterId]: nextSelection };
    selectionsRef.current = next;
    setSelectedNamespacesByClusterId(next);
    return nextSelection;
  }, []);

  // The cluster whose namespaces just came with its open response: the refresh
  // effect that runs as it becomes active has nothing to add, and asking again
  // was a second identical kubectl call a few hundred milliseconds later.
  const freshlyActivatedRef = useRef<string | null>(null);

  const activateClusterNamespaces = useCallback(
    (clusterId: string, availableNamespaces: string[]) => {
      freshlyActivatedRef.current = clusterId;
      const sortedNamespaces = Array.from(new Set(availableNamespaces.filter(Boolean))).sort((left, right) => left.localeCompare(right));
      const remembered = rememberedNamespacesForCluster(selectionsRef.current, clusterId);
      const reconciled = reconcileClusterNamespaceSelection(remembered, sortedNamespaces);
      setNamespaces((current) => (arraysEqual(current, sortedNamespaces) ? current : sortedNamespaces));
      setSelectedNamespaces(reconciled);
      rememberClusterSelection(clusterId, reconciled);
      return reconciled;
    },
    [rememberClusterSelection],
  );

  const forgetClusterNamespaces = useCallback((clusterId: string) => {
    if (clusterId in usageRef.current) {
      setNamespaceUsageByClusterId((current) => {
        const next = { ...current };
        delete next[clusterId];
        return next;
      });
    }
    const current = selectionsRef.current;
    if (!(clusterId in current)) return;
    const next = { ...current };
    delete next[clusterId];
    selectionsRef.current = next;
    setSelectedNamespacesByClusterId(next);
  }, []);

  const loadNamespaces = useCallback(
    async (clusterId = activeClusterId, silent = true, background = false) => {
      if (!api || !clusterId) return;
      // A background tick waits for the list it already asked for. Aborting it
      // instead meant a cluster that answers slower than the refresh interval
      // never got its namespace list at all - each tick killed the last one.
      // A cluster switch or an explicit load still supersedes the running one.
      if (background && namespaceLoadAbortRef.current && namespaceLoadClusterRef.current === clusterId) return;
      const requestId = namespaceLoadSeqRef.current + 1;
      namespaceLoadSeqRef.current = requestId;
      namespaceLoadAbortRef.current?.abort();
      const controller = new AbortController();
      namespaceLoadAbortRef.current = controller;
      namespaceLoadClusterRef.current = clusterId;

      try {
        const result = await api.namespaces(clusterId, controller.signal);
        if (controller.signal.aborted || namespaceLoadSeqRef.current !== requestId) return;
        // A poll that was started for a cluster the user has already left must not
        // publish that cluster's namespace list, and must not touch any selection.
        if (clusterId !== activeClusterId) return;
        const nextNamespaces = Array.from(new Set((result.items ?? []).map((item) => item.metadata?.name).filter((name): name is string => Boolean(name)))).sort((left, right) =>
          left.localeCompare(right),
        );

        setNamespaces((current) => (arraysEqual(current, nextNamespaces) ? current : nextNamespaces));

        const current = normalizeNamespaceSelection(selectedNamespacesRef.current);

        // `_cluster` is the temporary scope of a cluster-scoped resource such as
        // Nodes. The namespaced selection it hides is exactly what has to survive
        // that detour, so a background refresh may not rewrite it either.
        if (current.includes("_cluster")) return;

        // Namespace refresh must never widen an explicit user selection to "all".
        // During pod restart/delete flows the namespace list can be temporarily stale or empty,
        // and falling back to all namespaces makes the resource table suddenly show every pod.
        if (background || !nextNamespaces.length) return;

        const reconciled = reconcileClusterNamespaceSelection(current, nextNamespaces);
        rememberClusterSelection(clusterId, reconciled);
        if (!arraysEqual(current, reconciled)) setSelectedNamespaces(reconciled);
      } catch (err) {
        if (controller.signal.aborted || isAbortError(err) || namespaceLoadSeqRef.current !== requestId) return;
        if (!silent) onError(asErrorInfo(err));
      } finally {
        if (namespaceLoadSeqRef.current === requestId && namespaceLoadAbortRef.current === controller) {
          namespaceLoadAbortRef.current = null;
          namespaceLoadClusterRef.current = null;
        }
      }
    },
    [api, activeClusterId, onError, rememberClusterSelection],
  );

  const setNamespaceSelection = useCallback(
    (next: string | string[]) => {
      const normalized = normalizeNamespaceSelection(next);
      const selection = normalized.length ? normalized : ["all"];
      const previous = selectedNamespacesRef.current;
      setSelectedNamespaces(selection);
      if (!activeClusterId || selection.includes("_cluster")) return;
      rememberClusterSelection(activeClusterId, selection);
      // Both sides of the change count as used: stamping what is still selected
      // keeps it at the top, and stamping what was just removed starts its
      // countdown now rather than when it was first picked.
      const at = Date.now();
      setNamespaceUsageByClusterId((current) => ({ ...current, [activeClusterId]: rememberNamespaceUsage(current[activeClusterId] ?? {}, [...previous, ...selection], at) }));
    },
    [activeClusterId, rememberClusterSelection],
  );

  const restoreNamespacedSelection = useCallback(
    (clusterId = activeClusterId) => {
      // An absent entry must stay absent: `normalizeNamespaceSelection([])` is
      // `["all"]`, which would look like a remembered "all namespaces" choice.
      const rawStored = (clusterId ? selectionsRef.current[clusterId] : undefined) ?? [];
      const stored = rawStored.length ? normalizeNamespaceSelection(rawStored).filter((item) => item !== "_cluster") : [];
      // Without a stored selection there is nothing to restore, and falling back
      // to "all" would throw away the scope that is already on screen — which is
      // how the selector reset itself whenever the cluster id was momentarily
      // unknown. Only a cluster-scoped selection has no namespaced value to keep.
      const current = normalizeNamespaceSelection(selectedNamespacesRef.current).filter((item) => item !== "_cluster");
      const restored = stored.length ? stored : current.length ? current : ["all"];
      setSelectedNamespaces((previous) => (arraysEqual(previous, restored) ? previous : restored));
      return restored;
    },
    [activeClusterId],
  );

  useEffect(() => {
    if (!activeClusterId || !api) return;
    if (freshlyActivatedRef.current === activeClusterId) freshlyActivatedRef.current = null;
    else loadNamespaces(activeClusterId, true);
    const intervalSeconds = getAutoRefreshIntervalSeconds(settings);
    if (intervalSeconds <= 0) return;
    // Namespaces come and go far more rarely than the rows of a table, and this
    // followed the table's own interval - every 10 s by default, forever.
    const timer = window.setInterval(() => {
      if (!pageHidden()) loadNamespaces(activeClusterId, true, true);
    }, Math.max(intervalSeconds, NAMESPACE_REFRESH_FLOOR_SECONDS) * 1000);
    return () => window.clearInterval(timer);
  }, [api, activeClusterId, settings?.refreshIntervalSeconds, loadNamespaces]);

  useEffect(() => {
    return () => {
      namespaceLoadSeqRef.current += 1;
      namespaceLoadAbortRef.current?.abort();
      namespaceLoadAbortRef.current = null;
      namespaceLoadClusterRef.current = null;
    };
  }, [api, activeClusterId]);

  return {
    namespaces,
    setNamespaces,
    selectedNamespaces,
    selectedNamespacesByClusterId,
    namespaceUsage: (activeClusterId ? namespaceUsageByClusterId[activeClusterId] : undefined) ?? EMPTY_NAMESPACE_USAGE,
    setSelectedNamespaces,
    setNamespaceSelection,
    activateClusterNamespaces,
    forgetClusterNamespaces,
    restoreNamespacedSelection,
    loadNamespaces,
  };
}
