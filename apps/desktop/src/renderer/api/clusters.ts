import type { Cluster, ClusterKubeconfig, ClusterLiveSessions, DisconnectClusterResult } from "../types";
import type { ApiTransport } from "./transport";
import { checkApiResponse } from "./transport";

export function createClustersApi(client: Pick<ApiTransport, "request" | "fetchRaw">) {
  return {
    importCluster(sourcePath: string, displayName?: string) {
      return client.request<Cluster>("/clusters/import", { method: "POST", body: JSON.stringify({ sourcePath, displayName }) });
    },

    renameCluster(id: string, displayName: string, railLabel?: string) {
      return client.request<Cluster>(`/clusters/${id}`, { method: "PATCH", body: JSON.stringify({ displayName, railLabel }) });
    },

    reorderClusters(clusterIds: string[]) {
      return client.request<{ clusters: Cluster[] }>("/clusters/order", { method: "PUT", body: JSON.stringify({ clusterIds }) });
    },

    removeCluster(id: string) {
      return client.request<{ ok: boolean }>(`/clusters/${id}`, { method: "DELETE" });
    },

    openCluster(id: string) {
      return client.request<{ cluster: Cluster; namespaces: Array<{ metadata: { name: string } }> }>(`/clusters/${id}/open`, { method: "POST" });
    },

    // Disconnect answers 409 with the sessions it would have closed, and the
    // generic error path drops that payload, so this one reads the body itself.
    // Check and teardown are the same request: nothing can start in between.
    async disconnectCluster(id: string, force = false): Promise<DisconnectClusterResult> {
      const response = await client.fetchRaw(`/clusters/${id}/disconnect${force ? "?force=true" : ""}`, { method: "POST" });
      if (response.status === 409) {
        const body = (await response.json()) as { sessions?: ClusterLiveSessions };
        return { ok: false, sessions: body.sessions ?? { watches: 0, portForwards: 0, terminals: 0, sshSessions: 0 } };
      }
      await checkApiResponse(response);
      const body = (await response.json()) as { stopped?: ClusterLiveSessions };
      return { ok: true, stopped: body.stopped ?? { watches: 0, portForwards: 0, terminals: 0, sshSessions: 0 } };
    },

    openLastCluster() {
      return client.request<{ cluster: Cluster | null; namespaces?: Array<{ metadata: { name: string } }> }>("/clusters/last/open", { method: "POST" });
    },

    namespaces(clusterId: string, signal?: AbortSignal) {
      return client.request<{ items: Array<{ metadata: { name: string } }> }>(`/clusters/${clusterId}/namespaces`, { signal });
    },
    clusterKubeconfig(clusterId: string, signal?: AbortSignal) {
      return client.request<ClusterKubeconfig>(`/clusters/${clusterId}/kubeconfig`, { signal });
    },

    saveClusterKubeconfig(clusterId: string, content: string, typedName: string, revision: string, identity?: { displayName: string; railLabel: string }) {
      return client.request<{ ok: boolean; cluster: Cluster; path: string; cleanupFailed?: boolean }>(`/clusters/${clusterId}/kubeconfig`, {
        method: "PUT",
        body: JSON.stringify({ content, revision, identity, confirmation: { clusterId, action: "kubeconfig.update", typedName } }),
      });
    },
  };
}
