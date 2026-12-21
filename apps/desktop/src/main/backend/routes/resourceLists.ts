import { tableKind } from "../../../shared/tableRows";
import { writeError } from "../errors";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { ResourceSnapshotCache } from "../cache/resourceSnapshotCache";
import { type ConfigStore } from "../config/configStore";
import { writeJson } from "../http";
import { clusterCommand } from "../kubectl/clusterCommand";
import { KubectlError } from "../kubectl/errors";
import type { KubectlRunner } from "../kubectl/runner";
import { customListPath, forgetCustomListEndpoint, resolveCustomListEndpoint } from "../resources/customListPaths";
import { isTableSnapshot } from "../clusterClient/watchSnapshot";
import { normalizeWatchRows } from "../resources/watchRows";
import { normalizeResourceItems } from "../resources/normalizers";
import { rawListPath, withItemTypes } from "../resources/rawListPaths";
import {
  applyNamespaceMetricsSnapshot,
  applyNodeMetricsSnapshot,
  applyPodMetricsSnapshot,
  fetchNamespaceMetrics,
  fetchNodeMetrics,
  fetchPodMetrics,
  warmNodeDiskMetrics,
  type NamespaceMetricsSnapshot,
  type NodeMetricsSnapshot,
  type PodMetricsSnapshot,
} from "../resources/metrics";
import type { UsageHistorySampler } from "../resources/usageHistorySampler";
import { isRequestCancelled, requestAbortSignal, scopedSignal } from "../requestCancellation";
import { decodePathPart, parseBooleanQuery, validateIdentifier } from "../validation";
import { writeRouteError } from "./routeErrors";

const RESOURCE_TIMEOUT_SECONDS = 45;
const RESOURCE_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const READINESS_TIMEOUT_SECONDS = 5;
// How long a pod list may wait for its `kubectl top` once the list itself is
// ready. metrics-server is often slower than the API server on a big cluster,
// and the table used to stay blank until it answered (up to its 12 s timeout).
// Past this the rows go out with the usage KubeDeck already recorded.
export const LIST_METRICS_GRACE_MS = 300;
const READINESS_MAX_OUTPUT_BYTES = 1024 * 1024;

// The list of a scope from the API watch that keeps it in memory, started or
// awaited for it, or null when the server has to be read.
export type WatchedListSnapshot = (clusterId: string, resource: string, namespace: string, signal?: AbortSignal) => Promise<Record<string, unknown> | null> | Record<string, unknown> | null;

interface ResourceListTarget {
  clusterId: string;
  resource: string;
  namespace: string;
  useCache: boolean;
  forceRefresh: boolean;
  tableSince?: string;
}

function asItems(value: unknown): unknown[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const items = (value as Record<string, unknown>).items;
  return Array.isArray(items) ? items : [];
}

function clusterScopedWithoutNamespaceArgument(resource: string): boolean {
  return new Set([
    "namespaces",
    "namespace",
    "ns",
    "nodes",
    "node",
    "customresourcedefinitions",
    "customresourcedefinition",
    "crd",
    "crds",
    "customresourcedefinitions.apiextensions.k8s.io",
    "customresourcedefinition.apiextensions.k8s.io",
    "clusterroles",
    "clusterrole",
    "clusterrolebindings",
    "clusterrolebinding",
    "persistentvolumes",
    "persistentvolume",
    "storageclasses",
    "storageclass",
  ]).has(resource);
}

export function matchResourceListRoute(method: string | undefined, pathname: string, requestUrl: string | undefined): ResourceListTarget | null {
  if (method !== "GET") return null;

  const match = pathname.match(/^\/clusters\/([^/]+)\/resources\/([^/]+)$/);
  if (!match) return null;

  const url = new URL(requestUrl ?? pathname, "http://127.0.0.1");
  const rawNamespace = url.searchParams.get("namespace")?.trim() || "all";
  const namespace = rawNamespace === "all" || rawNamespace === "_cluster" ? rawNamespace : validateIdentifier(rawNamespace, "namespace");

  return {
    clusterId: validateIdentifier(decodePathPart(match[1], "cluster_id"), "cluster_id", 128),
    resource: validateIdentifier(decodePathPart(match[2], "resource"), "resource", 128).toLowerCase(),
    namespace,
    useCache: parseBooleanQuery(url.searchParams.get("useCache"), "useCache", false),
    ...(url.searchParams.get("tableRows") === "1" ? { tableSince: url.searchParams.get("since") ?? "" } : {}),
    forceRefresh: parseBooleanQuery(url.searchParams.get("forceRefresh"), "forceRefresh", false),
  };
}

// A built-in type is read straight from its API path: kubectl then only moves
// bytes, where `-o json` re-encodes every object - ten times the cost on a
// large list. A custom resource is read the same way once its group says which
// version it serves. A server that does not serve that path (an older cluster
// without that API version, a CRD that changed) gets the list the way it
// always did.
async function rawListPathFor(configStore: ConfigStore, runner: KubectlRunner, target: ResourceListTarget, signal?: AbortSignal): Promise<string | null> {
  const builtIn = rawListPath(target.resource, target.namespace);
  if (builtIn) return builtIn;
  try {
    const endpoint = await resolveCustomListEndpoint(configStore, runner, target.clusterId, target.resource, signal);
    return endpoint ? customListPath(endpoint, target.namespace) : null;
  } catch (error) {
    if (isRequestCancelled(error, signal)) throw error;
    return null;
  }
}

type ResourceListReader = (target: ResourceListTarget, signal?: AbortSignal) => Promise<Record<string, unknown>>;

async function listResource(
  configStore: ConfigStore,
  runner: KubectlRunner,
  target: ResourceListTarget,
  cache: ResourceSnapshotCache,
  signal?: AbortSignal,
  watched?: WatchedListSnapshot,
  read?: ResourceListReader,
): Promise<Record<string, unknown>> {
  // A scope an API watch keeps current is answered from memory: the reload a
  // watch event asks for no longer goes back to the API server.
  const snapshot = await watched?.(target.clusterId, target.resource, target.namespace, signal);
  if (isRequestCancelled(null, signal)) throw new KubectlError({ code: "KUBECTL_CANCELLED", message: "kubectl command cancelled", rawStderr: "", commandPreview: "" });
  if (snapshot) return snapshot;
  cache.recordFallback(target.clusterId, target.resource);
  if (read) {
    configStore.getCluster(target.clusterId);
    return read(target, signal);
  }
  const path = await rawListPathFor(configStore, runner, target, signal);
  if (path) {
    try {
      return withItemTypes(await runner.runJson(clusterCommand(configStore, target.clusterId, ["get", "--raw", path], RESOURCE_TIMEOUT_SECONDS, RESOURCE_MAX_OUTPUT_BYTES), signal));
    } catch (error) {
      if (!(error instanceof KubectlError) || error.info.code !== "NOT_FOUND" || isRequestCancelled(error, signal)) throw error;
      forgetCustomListEndpoint(target.clusterId, target.resource);
    }
  }
  return runner.runJson(clusterCommand(configStore, target.clusterId, resourceArgs(target), RESOURCE_TIMEOUT_SECONDS, RESOURCE_MAX_OUTPUT_BYTES), signal);
}

function resourceArgs(target: ResourceListTarget): string[] {
  const args = ["get", target.resource];

  if (!clusterScopedWithoutNamespaceArgument(target.resource)) {
    if (target.namespace === "all") args.push("-A");
    else if (target.namespace !== "_cluster") {
      args.push("-n", target.namespace);
    }
  }

  args.push("-o", "json");
  return args;
}

async function verifyClusterReadiness(configStore: ConfigStore, runner: KubectlRunner, clusterId: string, signal?: AbortSignal): Promise<void> {
  await runner.run(clusterCommand(configStore, clusterId, ["get", "--raw=/readyz"], READINESS_TIMEOUT_SECONDS, READINESS_MAX_OUTPUT_BYTES), signal);
}

type PendingListMetrics =
  | { kind: "pods"; snapshot: Promise<PodMetricsSnapshot | null> }
  | { kind: "nodes"; snapshot: Promise<NodeMetricsSnapshot> }
  | { kind: "namespaces"; snapshot: Promise<NamespaceMetricsSnapshot> }
  | null;

function startListMetrics(target: ResourceListTarget, configStore: ConfigStore, runner: KubectlRunner, signal?: AbortSignal): PendingListMetrics {
  const pending = startListMetricsCommand(target, configStore, runner, signal);
  // The list request can reject before the snapshot is awaited. Observing the
  // rejection here keeps a failing metrics command from surfacing as an
  // unhandled rejection; `applyListMetrics` still rethrows it when reached.
  pending?.snapshot.catch(() => undefined);
  return pending;
}

function startListMetricsCommand(target: ResourceListTarget, configStore: ConfigStore, runner: KubectlRunner, signal?: AbortSignal): PendingListMetrics {
  if (target.resource === "pods" || target.resource === "pod") {
    return { kind: "pods", snapshot: fetchPodMetrics(configStore, runner, target.clusterId, target.namespace, signal) };
  }

  if (target.resource === "nodes" || target.resource === "node") {
    return { kind: "nodes", snapshot: fetchNodeMetrics(configStore, runner, target.clusterId, signal) };
  }

  if (target.resource === "namespaces" || target.resource === "namespace" || target.resource === "ns") {
    return { kind: "namespaces", snapshot: fetchNamespaceMetrics(configStore, runner, target.clusterId, signal) };
  }

  return null;
}

const LATE = Symbol("late");

function withinGrace<T>(pending: Promise<T>, graceMs: number): Promise<T | typeof LATE> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof LATE>((resolve) => {
    timer = setTimeout(() => resolve(LATE), graceMs);
  });
  return Promise.race([pending, late]).finally(() => clearTimeout(timer));
}

async function applyListMetrics(
  pending: PendingListMetrics,
  rows: ReturnType<typeof normalizeResourceItems>,
  configStore: ConfigStore,
  runner: KubectlRunner,
  target: ResourceListTarget,
  usageHistory: UsageHistorySampler,
  reuse: boolean,
  signal?: AbortSignal,
): Promise<void> {
  const clusterId = target.clusterId;
  if (!pending) return;
  if (pending.kind === "pods") {
    let snapshot = await withinGrace(pending.snapshot, LIST_METRICS_GRACE_MS);
    signal?.throwIfAborted();
    if (snapshot === LATE) {
      // Nothing measured in time: start from an empty reading and let the
      // backfill below fill every pod from the recorded samples. The late
      // reading is dropped - it would be no fresher than the next sample.
      snapshot = { metrics: new Map(), allNamespaces: target.namespace === "all" };
    }
    if (snapshot) {
      // The list's own `kubectl top` reading is deliberately NOT recorded any
      // more. It is rounded to whole millicores and carries no scrape
      // timestamp, so it can neither be deduplicated against the background
      // sampler nor match its precision - and a table on a short auto-refresh
      // would contribute more of these rounded points than the sampler
      // contributes real ones. The sampler polls cluster-wide at the rate
      // metrics-server publishes, so nothing is missed by leaving it out.
      //
      // A pod that metrics-server only started reporting after this list call
      // was issued would otherwise show N/A in the table while the drawer
      // shows a recorded reading for the very same pod.
      usageHistory.backfillPodMetrics(clusterId, snapshot.metrics, rows, snapshot.allNamespaces, target.namespace);
    }
    // Applied last so the backfilled entries go through the same percentage
    // and sorting math as the ones kubectl returned.
    applyPodMetricsSnapshot(snapshot, rows, reuse);
    // A pod list is the only place the workload behind a pod name is visible,
    // so it is also where the background sampler's rows get attributed.
    usageHistory.attributePods(clusterId, rows);
  } else if (pending.kind === "namespaces") applyNamespaceMetricsSnapshot(await pending.snapshot, rows);
  else {
    applyNodeMetricsSnapshot(await pending.snapshot, rows, reuse);
    // Disk usage is one kubelet round trip per node and is fetched separately
    // by the table, so it is started here rather than awaited: the response
    // stays as fast as it is now and the bars have a head start.
    warmNodeDiskMetrics(configStore, runner, clusterId, rows);
  }
}

async function loadResources(
  response: ServerResponse,
  target: ResourceListTarget,
  configStore: ConfigStore,
  runner: KubectlRunner,
  cache: ResourceSnapshotCache,
  usageHistory: UsageHistorySampler,
  isConnected: (clusterId: string) => boolean,
  signal?: AbortSignal,
  watched?: WatchedListSnapshot,
  read?: ResourceListReader,
): Promise<void> {
  // Browsing a connected cluster is what starts its usage history: sampling
  // every configured cluster regardless of use would spend kubectl processes
  // on endpoints the user never opened, and a disconnected one must not be
  // revived from here either - the rail's left click connects first.
  if (isConnected(target.clusterId)) usageHistory.ensureCluster(target.clusterId);

  if (target.useCache && !target.forceRefresh) {
    const cached = cache.get(target.clusterId, target.resource, target.namespace);

    if (cached) {
      try {
        await verifyClusterReadiness(configStore, runner, target.clusterId, signal);
      } catch (error) {
        // An abandoned request says nothing about the cluster, so its cached
        // snapshots must survive: dropping them here would cost the next
        // reader a full reload for a probe nobody was waiting for.
        if (!isRequestCancelled(error, signal)) cache.clear(target.clusterId, "cluster.unavailable");
        throw error;
      }

      signal?.throwIfAborted();
      writeJson(response, cached);
      return;
    }
  }

  // `kubectl top` and the resource quota lookup do not depend on the list, so
  // they run alongside `kubectl get` instead of after it. The usage bars used to
  // wait for two kubectl round trips in sequence, which is what made the node and
  // pod usage columns appear long after the table itself.
  const metrics = startListMetrics(target, configStore, runner, signal);

  try {
    const data = await listResource(configStore, runner, target, cache, signal, watched, read);

    const rawItems = asItems(data);
    const reused = target.tableSince !== undefined && isTableSnapshot(target.resource, rawItems) ? normalizeWatchRows(target.resource, rawItems) : null;
    const rows = reused?.rows ?? normalizeResourceItems(target.resource, rawItems);

    signal?.throwIfAborted();
    await applyListMetrics(metrics, rows, configStore, runner, target, usageHistory, Boolean(reused), signal);

    signal?.throwIfAborted();
    cache.recordRows(target.clusterId, target.resource, reused?.recalculated ?? rows.length);
    const result = cache.set(target.clusterId, target.resource, target.namespace, {
      items: rows,
      rawCount: rawItems.length,
      kind: "ResourceList",
    });

    writeJson(response, tableKind(target.resource) && target.tableSince !== undefined ? cache.encodeRows(target.clusterId, target.resource, target.namespace, target.tableSince, result) : result);
  } catch (error) {
    if (error instanceof KubectlError && !isRequestCancelled(error, signal)) {
      cache.clear(target.clusterId, "kubectl.failure");
    }
    throw error;
  }
}

function handleCacheStatus(request: IncomingMessage, response: ServerResponse, pathname: string, cache: ResourceSnapshotCache, clearDiscoveryCache: (clusterId?: string) => void): boolean {
  if (request.method === "GET" && pathname === "/resource-cache/status") {
    writeJson(response, cache.status());
    return true;
  }

  if (request.method === "POST" && pathname === "/resource-cache/clear") {
    const url = new URL(request.url ?? pathname, "http://127.0.0.1");
    const rawClusterId = url.searchParams.get("cluster_id")?.trim();
    const clusterId = rawClusterId ? validateIdentifier(rawClusterId, "cluster_id", 128) : undefined;
    const cleared = cache.clear(clusterId, clusterId ? "manual.clear_cluster" : "manual.clear_all");
    clearDiscoveryCache(clusterId);
    writeJson(response, { cleared });
    return true;
  }

  return false;
}

export function handleResourceListRequest(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  configStore: ConfigStore,
  runner: KubectlRunner,
  cache: ResourceSnapshotCache,
  clearDiscoveryCache: (clusterId?: string) => void,
  usageHistory: UsageHistorySampler,
  isConnected: (clusterId: string) => boolean,
  log: (message: string) => void,
  watched?: WatchedListSnapshot,
  read?: ResourceListReader,
  clusterSignal?: (clusterId: string) => AbortSignal | undefined,
): boolean {
  try {
    if (handleCacheStatus(request, response, pathname, cache, clearDiscoveryCache)) {
      return true;
    }

    const target = matchResourceListRoute(request.method, pathname, request.url);
    if (!target) return false;

    // Switching resource tabs aborts the previous load in the renderer; without
    // this the kubectl process behind it kept running for an answer that could
    // no longer be delivered.
    const signal = requestAbortSignal(request, response);
    const generation = clusterSignal?.(target.clusterId);
    const { signal: operationSignal, dispose } = scopedSignal(signal, generation);
    void loadResources(response, target, configStore, runner, cache, usageHistory, isConnected, operationSignal, watched, read)
      .catch((error) => {
        // The client is still listening when only the cluster generation ends.
        if (signal.aborted) return;
        if (generation?.aborted || (error instanceof Error && error.name === "AbortError")) {
          writeError(response, 409, "CLUSTER_NOT_CONNECTED", "Cluster is disconnected");
          return;
        }
        writeRouteError(response, error, log, { label: "resource list", fallbackCode: "RESOURCE_LIST_FAILED", fallbackMessage: "Unable to load Kubernetes resources" });
      })
      .finally(dispose);

    return true;
  } catch (error) {
    writeRouteError(response, error, log, { label: "resource list", fallbackCode: "RESOURCE_LIST_FAILED", fallbackMessage: "Unable to load Kubernetes resources" });
    return true;
  }
}
