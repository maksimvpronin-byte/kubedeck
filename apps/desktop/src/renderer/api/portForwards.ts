import type { PortForwardSession, PortForwardStartRequest } from "../types";
import type { ApiTransport } from "./transport";

export function createPortForwardsApi(client: Pick<ApiTransport, "request">) {
  return {
    portForwards(signal?: AbortSignal) {
      return client.request<{ items: PortForwardSession[] }>("/port-forwards", { signal });
    },

    startPortForward(clusterId: string, request: PortForwardStartRequest) {
      return client.request<PortForwardSession>(`/clusters/${clusterId}/port-forwards`, { method: "POST", body: JSON.stringify(request) });
    },

    stopPortForward(id: string) {
      return client.request<{ ok: boolean }>(`/port-forwards/${id}`, { method: "DELETE" });
    },
  };
}
