import { tableKind } from "../../../shared/tableRows";
import { loadAggregateSource } from "../cache/aggregateSourceCache";
import type { KubectlRunner } from "../kubectl/runner";
import { ApiResourcesWaitAbandoned } from "../resources/apiResourcesCache";
import type { ApiResourceDefinition } from "../search/searchEngine";
import type { ClusterHelper } from "./helper";

export type Panel = "overview" | "problems" | "search" | "related";

// Pin the whole fan-out, including queued reads, to the original connection.
export function panelSignal(helper: ClusterHelper | undefined, clusterId: string, caller?: AbortSignal) {
  if (!helper) return caller;
  const lifetime = helper.clusterSignal(clusterId);
  if (!lifetime) throw new Error("Cluster is disconnected");
  return caller ? AbortSignal.any([caller, lifetime]) : lifetime;
}

export async function panelDefinitions(helper: ClusterHelper, clusterId: string, signal?: AbortSignal, timeoutMs = 30000): Promise<ApiResourceDefinition[]> {
  const deadline = AbortSignal.timeout(Math.ceil(timeoutMs));
  try {
    const data = await helper.discoverResources(clusterId, signal ? AbortSignal.any([signal, deadline]) : deadline);
    return (data.items as ApiResourceDefinition[]).map((row) => ({
      ...row,
      apiGroup: row.apiGroup.includes("/") ? row.apiGroup.split("/")[0] : "",
    }));
  } catch (error) {
    if (deadline.aborted) throw new ApiResourcesWaitAbandoned("timeout");
    throw error;
  }
}

export async function searchItems(runner: KubectlRunner, helper: ClusterHelper, clusterId: string, resource: string, namespace: string, signal?: AbortSignal) {
  if (tableKind(resource)) {
    const items = await runner.tableSource?.(clusterId, resource, namespace)?.read(signal, 12 * 1024 * 1024);
    signal?.throwIfAborted();
    if (items) return items;
  }
  return helper.panelObjects("search", clusterId, resource, namespace, signal);
}

export async function aggregateItems(
  runner: KubectlRunner,
  helper: ClusterHelper | undefined,
  panel: "overview" | "problems",
  clusterId: string,
  resource: string,
  namespace: string,
  signal: AbortSignal | undefined,
  cli: (signal: AbortSignal) => Promise<unknown[]>,
) {
  const watched = helper && tableKind(resource) ? runner.tableSource?.(clusterId, resource, namespace) : undefined;
  // A watch owns its base. Keeping a second TTL entry would retain
  // removed objects and could serve a snapshot after a permission failure.
  if (helper && watched) {
    const items = await watched.read(signal);
    signal?.throwIfAborted();
    if (items) return items;
    return helper.panelObjects(panel, clusterId, resource, namespace, signal);
  }
  const source = { clusterId, resource: resource === "events" ? "events:warning" : resource, namespace, lifetime: helper?.clusterSignal(clusterId) };
  return loadAggregateSource(
    source,
    async (shared) => {
      if (!helper) return cli(shared);
      return helper.panelObjects(panel, clusterId, resource, namespace, shared);
    },
    signal,
  );
}
