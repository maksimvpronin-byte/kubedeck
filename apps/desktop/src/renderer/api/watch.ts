import type { ResourceWatchEvent, WatchSession, WatchStatus } from "../types";
import type { ApiTransport } from "./transport";

export function createWatchApi(client: Pick<ApiTransport, "request" | "socketUrl">) {
  return {
    watchStatus() {
      return client.request<WatchStatus>("/watches/status");
    },

    startWatch(clusterId: string, resource: string, namespace = "all") {
      return client.request<WatchSession & { alreadyRunning?: boolean }>(`/clusters/${clusterId}/watches`, {
        method: "POST",
        body: JSON.stringify({ resource, namespace }),
      });
    },

    stopWatch(id: string) {
      return client.request<{ ok: boolean; found: boolean; watch?: WatchSession }>(`/watches/${id}`, { method: "DELETE" });
    },

    stopAllWatches() {
      return client.request<{ ok: boolean; stopped: number; watches: WatchSession[] }>("/watches/stop-all", { method: "POST" });
    },
    resourceWatchEventsUrl(clusterId: string, resource: string, namespace = "all") {
      const params = new URLSearchParams();
      params.set("namespace", namespace || "all");
      const url = client.socketUrl(`/clusters/${clusterId}/resources/${encodeURIComponent(resource)}/watch-events`, params);
      return url.toString();
    },
    parseResourceWatchEvent(raw: string): ResourceWatchEvent | null {
      try {
        const parsed = JSON.parse(raw) as ResourceWatchEvent;
        return parsed && typeof parsed === "object" ? parsed : null;
      } catch {
        return null;
      }
    },
  };
}
