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
