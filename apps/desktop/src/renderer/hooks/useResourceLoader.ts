import { tableKind, type TableBase } from "../../shared/tableRows";
import { useCallback, useEffect, useRef } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { ApiClient } from "../api";
import { beginBootStage, completeBootStage, failBootStage } from "../bootProgress";
import type { Cluster, ErrorInfo, ResourceRow } from "../types";
import { asErrorInfo, isAbortError } from "../utils/errors";
import { loadNamespaceResourceBatches, normalizeNamespaceSelection, resourceScopeKey } from "../utils/kubeResources";
import { carryNodeDisk } from "../utils/nodeDiskCarry";

const RESOURCE_LOAD_TIMEOUT_MS = 30_000;

function isClusterUnavailableError(info: ErrorInfo) {
  const text = `${info.code ?? ""} ${info.message ?? ""} ${info.rawStderr ?? ""}`.toLowerCase();
  return [
    "connection refused",
    "connectex",
    "i/o timeout",
    "context deadline exceeded",
    "no route to host",
    "network is unreachable",
    "host is unreachable",
    "unable to connect to the server",
    "the connection to the server",
    "tls handshake timeout",
    "dial tcp",
    "temporary failure in name resolution",
    "no such host",
    "server has asked for the client to provide credentials",
    "unauthorized",
    "certificate signed by unknown authority",
  ].some((needle) => text.includes(needle));
}

// A load that failed for the table on screen. The table needs it to tell
// "this scope has no such resources" from "the list could not be read"; the
// shared error panel alone cannot, since any other request may have set it.
export interface ResourceLoadFailure {
  clusterId: string;
  resource: string;
  error: ErrorInfo;
  // When the rows on screen are the last good list of the same scope, kept
  // through a failed refresh: the time that list was read. Absent when there
  // is nothing on screen to trust.
  staleSince?: number;
}

// A refused list is not a stale one: rows read before access was withdrawn
// must not stay on screen as if they were still allowed.
function isPermissionError(info: ErrorInfo) {
  const code = (info.code ?? "").toUpperCase();
  const text = `${info.message ?? ""} ${info.rawStderr ?? ""}`.toLowerCase();
  return code.includes("FORBIDDEN") || text.includes("forbidden") || (text.includes("cannot") && text.includes("resource"));
}

interface UseResourceLoaderOptions {
  drawerDirtyRef?: { current: boolean };
  api: Pick<ApiClient, "clearResourceCache" | "resources"> | null;
  activeCluster: Cluster | null;
  resource: string;
  namespaces: string[];
  setRows: Dispatch<SetStateAction<Record<string, ResourceRow[]>>>;
  setNamespaces: Dispatch<SetStateAction<string[]>>;
  setActiveCluster: Dispatch<SetStateAction<Cluster | null>>;
  setUnavailableCluster: Dispatch<SetStateAction<Cluster | null>>;
  setSelectedRow: Dispatch<SetStateAction<ResourceRow | null>>;
  clearPendingActions: () => void;
  setLoading: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<ErrorInfo | null>>;
  setLoadFailure?: Dispatch<SetStateAction<ResourceLoadFailure | null>>;
}

type ResourceLoad = (clusterId?: string, nextResource?: string, nextNamespaces?: string | string[], silent?: boolean, full?: boolean) => Promise<boolean>;

export function useResourceLoader({
  api,
  activeCluster,
  resource,
  namespaces,
  setRows,
  setNamespaces,
  setActiveCluster,
  setUnavailableCluster,
  setSelectedRow,
  clearPendingActions,
  setLoading,
  setError,
  setLoadFailure,
  drawerDirtyRef,
}: UseResourceLoaderOptions) {
  const viewKey = resourceScopeKey(activeCluster?.id ?? "", resource, namespaces);
  const view = useRef({ key: viewKey });
  if (view.current.key !== viewKey) view.current = { key: viewKey };
  const owner = view.current;
  const tableBasesRef = useRef<Array<TableBase<ResourceRow> | undefined>>([]);
  const abortRef = useRef<AbortController | null>(null);
  const requestSequenceRef = useRef(0);
  const loadedScopeRef = useRef(new Map<string, string>());
  const inFlightScopeRef = useRef<string | null>(null);
  const pendingSilentRefreshRef = useRef<"full" | "normal" | null>(null);
  const loadRef = useRef<ResourceLoad | null>(null);
  // The request that turned the loading flag on is the one that turns it off.
  // Clearing it by request sequence alone left it on for good whenever a
  // silent refresh superseded an explicit load: the explicit one was no
  // longer current, and the silent one never touches the flag.
  const loadingOwnerRef = useRef<number | null>(null);
  const loadedAtRef = useRef(new Map<string, number>());

  useEffect(() => () => abortRef.current?.abort(), []);

  const load = useCallback<ResourceLoad>(
    async (clusterId = activeCluster?.id, nextResource = resource, nextNamespaces: string | string[] = namespaces, silent = false, full = false) => {
      if (view.current !== owner || !api || !clusterId || clusterId !== activeCluster?.id || nextResource === "port-forwards") return false;

      const normalizedNamespaces = normalizeNamespaceSelection(nextNamespaces);
      const scopeKey = resourceScopeKey(clusterId, nextResource, normalizedNamespaces);

      const incremental = Boolean(tableKind(nextResource));
      if (full || !incremental || !silent || loadedScopeRef.current.get(nextResource) !== scopeKey) tableBasesRef.current = [];

      // A silent refresh must never abort a running load of the same scope.
      // Watch events on a busy cluster arrive faster than a wide `kubectl get -A`
      // finishes, so aborting here starved the load and left the table on the
      // rows of the previously selected namespace.
      if (silent && inFlightScopeRef.current === scopeKey) {
        if (full) pendingSilentRefreshRef.current = "full";
        else pendingSilentRefreshRef.current ??= "normal";
        return false;
      }

      const requestId = requestSequenceRef.current + 1;
      requestSequenceRef.current = requestId;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      inFlightScopeRef.current = scopeKey;
      let timedOut = false;
      const timeoutId = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, RESOURCE_LOAD_TIMEOUT_MS);

      // Rows are dropped before the request is awaited when the scope changes,
      // so an aborted or failing load cannot leave another scope on screen.
      if (loadedScopeRef.current.get(nextResource) !== scopeKey) {
        loadedScopeRef.current.delete(nextResource);
        loadedAtRef.current.delete(nextResource);
        pendingSilentRefreshRef.current = null;
        setRows((current) => (current[nextResource]?.length ? { ...current, [nextResource]: [] } : current));
        setLoadFailure?.((current) => (current?.resource === nextResource ? null : current));
        clearPendingActions();
      }

      // While the boot screen is still up this is the stage it ends on: a
      // window handed over before its first table has rows looks like it is
      // still starting, which is exactly what it was doing before.
      beginBootStage("resources", nextResource);
      // A silent load that takes over from an explicit one keeps the flag on:
      // the table is still waiting for its rows.
      if (!silent || loadingOwnerRef.current !== null) {
        loadingOwnerRef.current = requestId;
        setLoading(true);
      }
      try {
        const responses = await loadNamespaceResourceBatches(api, clusterId, nextResource, normalizedNamespaces, controller.signal, {
          useCache: false,
          forceRefresh: true,
          ...(incremental ? { tableBases: tableBasesRef.current } : {}),
        });
        if (view.current !== owner || requestSequenceRef.current !== requestId) return false;
        tableBasesRef.current = incremental ? responses.map((response) => response.tableBase) : [];
        const items = responses.length === 1 ? responses[0].items : responses.flatMap((response) => response.items);
        setRows((current) => {
          if (incremental && current[nextResource]?.length === items.length && items.every((item, i) => item === current[nextResource][i])) return current;
          return { ...current, [nextResource]: nextResource === "nodes" ? carryNodeDisk(current.nodes, items) : items };
        });
        loadedScopeRef.current.set(nextResource, scopeKey);
        loadedAtRef.current.set(nextResource, Date.now());
        setLoadFailure?.((current) => (current?.resource === nextResource ? null : current));
        setError(null);
        setUnavailableCluster((current) => (current?.id === clusterId ? null : current));
        return true;
      } catch (error) {
        if (view.current !== owner || requestSequenceRef.current !== requestId) return false;
        tableBasesRef.current = [];
        if (isAbortError(error)) {
          if (timedOut) {
            const timeout: ErrorInfo = {
              code: "RESOURCE_LOAD_TIMEOUT",
              message: `${nextResource} refresh did not finish within ${RESOURCE_LOAD_TIMEOUT_MS / 1000} seconds. Try a narrower namespace or refresh again.`,
              rawStderr: "",
              commandPreview: `kubectl get ${nextResource}`,
            };
            // A timed-out refresh leaves the rows alone, so they are the last
            // good list of this scope if there was one.
            setLoadFailure?.({ clusterId, resource: nextResource, error: timeout, staleSince: loadedAtRef.current.get(nextResource) });
            setError(timeout);
          }
          return false;
        }

        const info = asErrorInfo(error);
        failBootStage("resources", info.message);
        if (isClusterUnavailableError(info)) {
          void api.clearResourceCache(clusterId).catch(() => undefined);
          setRows({});
          loadedScopeRef.current.clear();
          loadedAtRef.current.clear();
          // Auto-reopening a disconnected cluster resets its namespace and unmounts
          // the editor. Leave the failed table empty and let normal refresh retry.
          if (drawerDirtyRef?.current) {
            clearPendingActions();
            setLoadFailure?.({ clusterId, resource: nextResource, error: info });
            setError(info);
            return false;
          }
          setNamespaces([]);
          setUnavailableCluster((current) => current ?? activeCluster ?? null);
          setActiveCluster((current) => (current?.id === clusterId ? null : current));
        } else {
          // A refresh of the scope on screen that fails keeps the last good
          // list, marked with its age - a dropped VPN should not blank a table
          // the user is reading. A refusal does not: those rows were read
          // before access was withdrawn.
          const lastGoodAt = loadedScopeRef.current.get(nextResource) === scopeKey ? loadedAtRef.current.get(nextResource) : undefined;
          if (lastGoodAt !== undefined && !isPermissionError(info)) {
            setLoadFailure?.({ clusterId, resource: nextResource, error: info, staleSince: lastGoodAt });
            setError(info);
            return false;
          }
          setRows((current) => ({ ...current, [nextResource]: [] }));
          // An empty table belongs to the scope that failed, so the next refresh
          // of the same scope does not need to clear it again.
          loadedScopeRef.current.set(nextResource, scopeKey);
          loadedAtRef.current.delete(nextResource);
          setLoadFailure?.({ clusterId, resource: nextResource, error: info });
        }
        setSelectedRow(null);
        clearPendingActions();
        setError(info);
        return false;
      } finally {
        completeBootStage("resources");
        window.clearTimeout(timeoutId);
        if (loadingOwnerRef.current === requestId) {
          loadingOwnerRef.current = null;
          setLoading(false);
        }
        if (requestSequenceRef.current === requestId) {
          if (abortRef.current === controller) abortRef.current = null;
          if (inFlightScopeRef.current === scopeKey) inFlightScopeRef.current = null;
          if (view.current === owner && pendingSilentRefreshRef.current) {
            const reloadFull = pendingSilentRefreshRef.current === "full";
            pendingSilentRefreshRef.current = null;
            void loadRef.current?.(clusterId, nextResource, normalizedNamespaces, true, reloadFull);
          }
        }
      }
    },
    [
      owner,
      drawerDirtyRef,
      api,
      activeCluster,
      resource,
      namespaces,
      setRows,
      setNamespaces,
      setActiveCluster,
      setUnavailableCluster,
      setSelectedRow,
      clearPendingActions,
      setLoading,
      setError,
      setLoadFailure,
    ],
  );
  loadRef.current = load;
  return load;
}
