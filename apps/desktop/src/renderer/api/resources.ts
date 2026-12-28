import { applyTableParts, type TableBase, type TablePart, tableKind } from "../../shared/tableRows";
import type {
  ClusterOverviewResponse,
  GlobalSearchResponse,
  PodUsageResponse,
  ProblemsResponse,
  RelatedResourcesResponse,
  ResourceCacheStatus,
  ResourceDefinition,
  ResourceEventsResponse,
  ResourceRow,
  ServiceEndpointsResponse,
  UsageHistoryResponse,
} from "../types";
import { hasResourceUid } from "../utils/kubeResources";
import type { ApiTransport } from "./transport";

export function createResourcesApi(client: Pick<ApiTransport, "request">) {
  return {
    resourceCacheStatus() {
      return client.request<ResourceCacheStatus>("/resource-cache/status");
    },

    clearResourceCache(clusterId?: string) {
      const suffix = clusterId ? `?cluster_id=${encodeURIComponent(clusterId)}` : "";
      return client.request<{ cleared: number }>(`/resource-cache/clear${suffix}`, { method: "POST" });
    },
    async resources(
      clusterId: string,
      resource: string,
      namespace: string,
      signal?: AbortSignal,
      options: { useCache?: boolean; forceRefresh?: boolean; tableBase?: TableBase<ResourceRow> | null } = {},
    ) {
      const params = new URLSearchParams({ namespace: namespace === "=all" ? "all" : namespace });
      if (options.useCache) params.set("useCache", "true");
      if (options.forceRefresh) params.set("forceRefresh", "true");
      type List = { items: ResourceRow[]; rawCount: number; cached?: boolean; cacheTtlSeconds?: number; tableBase?: TableBase<ResourceRow> };
      const path = `/clusters/${clusterId}/resources/${resource}?${params.toString()}`;
      if (namespace === "=all") {
        const result = await client.request<List>(path, { signal });
        const items = result.items.filter((item) => item.namespace === "all");
        return { ...result, items, rawCount: items.length };
      }
      if (!tableKind(resource) || options.tableBase === undefined) return client.request<List>(path, { signal });
      const scope = JSON.stringify([clusterId, resource, namespace]);
      const base = options.tableBase?.scope === scope ? options.tableBase : null;
      const data = await client.request<List & { kind?: string; scope?: string; revision?: string; baseRevision?: string; parts?: TablePart<ResourceRow>[] }>(
        path + "&tableRows=1" + (base ? "&since=" + encodeURIComponent(base.revision) : ""),
        { signal },
      );
      if (!data.revision && !data.baseRevision && Array.isArray(data.items)) return data;
      const items = data.kind === "TableRowsV1" && base ? applyTableParts(base, data) : data.kind === "ResourceList" ? data.items : null;
      if (data.scope !== scope || !data.revision || !Array.isArray(items) || items.length !== data.rawCount) return client.request<List>(path, { signal });
      return { items, rawCount: data.rawCount, tableBase: { scope, revision: data.revision, items } };
    },

    resourceDefinitions(clusterId: string, signal?: AbortSignal) {
      return client.request<{ items: ResourceDefinition[] }>(`/clusters/${clusterId}/resource-definitions`, { signal });
    },

    problems(clusterId: string, signal?: AbortSignal) {
      return client.request<ProblemsResponse>(`/clusters/${clusterId}/problems`, { signal });
    },

    overview(clusterId: string, namespaces: string[], signal?: AbortSignal) {
      const namespace = namespaces.length ? namespaces.join(",") : "all";
      return client.request<ClusterOverviewResponse>(`/clusters/${clusterId}/overview?namespace=${encodeURIComponent(namespace)}`, { signal });
    },
    search(clusterId: string, query: string, namespace = "all", limit = 120, includeCrdInstances = true, signal?: AbortSignal) {
      const params = new URLSearchParams({
        q: query,
        namespace,
        limit: String(limit),
        includeCrdInstances: String(includeCrdInstances),
      });
      return client.request<GlobalSearchResponse>(`/clusters/${clusterId}/search?${params.toString()}`, { signal });
    },

    resourceText(clusterId: string, resource: string, namespace: string, name: string, view: "yaml" | "describe", signal?: AbortSignal, uid?: string) {
      const query = view === "describe" && hasResourceUid(uid) ? "?uid=" + encodeURIComponent(uid) : "";
      return client.request<string>(`/clusters/${clusterId}/resources/${encodeURIComponent(resource)}/${encodeURIComponent(namespace || "_cluster")}/${encodeURIComponent(name)}/${view}${query}`, {
        signal,
      });
    },

    resourceMetrics(clusterId: string, resource: string, namespace: string, name: string, signal?: AbortSignal, uid?: string) {
      return client.request<ResourceRow>(
        `/clusters/${clusterId}/resources/${encodeURIComponent(resource)}/${encodeURIComponent(namespace || "_cluster")}/${encodeURIComponent(name)}/metrics${uid ? "?uid=" + encodeURIComponent(uid) : ""}`,
        { signal },
      );
    },

    serviceEndpoints(clusterId: string, resource: string, namespace: string, name: string, signal?: AbortSignal, uid?: string) {
      const query = hasResourceUid(uid) ? "?uid=" + encodeURIComponent(uid) : "";
      return client.request<ServiceEndpointsResponse>(
        `/clusters/${clusterId}/resources/${encodeURIComponent(resource)}/${encodeURIComponent(namespace || "_cluster")}/${encodeURIComponent(name)}/endpoints${query}`,
        { signal },
      );
    },

    podUsage(clusterId: string, namespace: string, signal?: AbortSignal) {
      return client.request<PodUsageResponse>(`/clusters/${clusterId}/pod-usage?namespace=${encodeURIComponent(namespace)}`, { signal });
    },

    usageHistory(clusterId: string, resource: string, namespace: string, name: string, signal?: AbortSignal) {
      return client.request<UsageHistoryResponse>(
        `/clusters/${clusterId}/resources/${encodeURIComponent(resource)}/${encodeURIComponent(namespace || "_cluster")}/${encodeURIComponent(name)}/usage-history`,
        { signal },
      );
    },

    resourceEvents(clusterId: string, resource: string, namespace: string, name: string, signal?: AbortSignal) {
      return client.request<ResourceEventsResponse>(
        `/clusters/${clusterId}/resources/${encodeURIComponent(resource)}/${encodeURIComponent(namespace || "_cluster")}/${encodeURIComponent(name)}/events`,
        {
          signal,
        },
      );
    },

    relatedResources(clusterId: string, resource: string, namespace: string, name: string, signal?: AbortSignal, uid?: string) {
      const query = hasResourceUid(uid) ? "?uid=" + encodeURIComponent(uid) : "";
      return client.request<RelatedResourcesResponse>(
        `/clusters/${clusterId}/resources/${encodeURIComponent(resource)}/${encodeURIComponent(namespace || "_cluster")}/${encodeURIComponent(name)}/related${query}`,
        { signal },
      );
    },
  };
}
