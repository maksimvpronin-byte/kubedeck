import type { DeploymentLogTargetsResponse, PodLogsStreamMessage } from "../types";
import type { ApiTransport } from "./transport";

export function createLogsApi(client: Pick<ApiTransport, "request" | "socketUrl">) {
  return {
    podText(clusterId: string, namespace: string, name: string, view: "yaml" | "describe" | "logs", tail = 500, follow = false, signal?: AbortSignal) {
      const suffix = view === "logs" ? `?tail=${tail}&follow=${follow}` : "";
      return client.request<string>(`/clusters/${clusterId}/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/${view}${suffix}`, { signal });
    },

    podLogs(
      clusterId: string,
      namespace: string,
      name: string,
      options: { uid?: string; tail?: number; previous?: boolean; timestamps?: boolean; container?: string; all?: boolean } = {},
      signal?: AbortSignal,
    ) {
      const params = new URLSearchParams({
        previous: String(Boolean(options.previous)),
        timestamps: String(Boolean(options.timestamps)),
      });
      if (options.all) {
        params.set("all", "true");
      } else {
        params.set("tail", String(options.tail ?? 500));
      }
      if (options.container) params.set("container", options.container);
      if (options.uid) params.set("uid", options.uid);
      return client.request<string>(`/clusters/${clusterId}/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/logs?${params.toString()}`, { signal });
    },

    deploymentLogTargets(clusterId: string, namespace: string, name: string, signal?: AbortSignal, uid?: string) {
      return client.request<DeploymentLogTargetsResponse>(
        `/clusters/${clusterId}/deployments/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/log-targets${uid ? "?uid=" + encodeURIComponent(uid) : ""}`,
        { signal },
      );
    },

    deploymentLogs(
      clusterId: string,
      namespace: string,
      name: string,
      options: { tail?: number; previous?: boolean; timestamps?: boolean; container?: string; pod?: string; all?: boolean; uid?: string } = {},
      signal?: AbortSignal,
    ) {
      const params = new URLSearchParams({
        previous: String(Boolean(options.previous)),
        timestamps: String(Boolean(options.timestamps)),
      });
      if (options.all) {
        params.set("all", "true");
      } else {
        params.set("tail", String(options.tail ?? 500));
      }
      if (options.container) params.set("container", options.container);
      if (options.uid) params.set("uid", options.uid);
      if (options.pod) params.set("pod", options.pod);
      return client.request<string>(`/clusters/${clusterId}/deployments/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/logs?${params.toString()}`, { signal });
    },
    // Following a pod is a stream, not a poll: one `kubectl logs -f` behind a
    // socket instead of a full tail re-fetched every three seconds.
    podLogsStreamUrl(clusterId: string, namespace: string, name: string, options: { uid?: string; container?: string; tail?: number; timestamps?: boolean; previous?: boolean } = {}) {
      const params = new URLSearchParams();
      if (options.uid) params.set("uid", options.uid);
      if (options.container) params.set("container", options.container);
      if (options.tail) params.set("tail", String(options.tail));
      if (options.timestamps) params.set("timestamps", "true");
      if (options.previous) params.set("previous", "true");
      const url = client.socketUrl(`/clusters/${clusterId}/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/logs/stream`, params);
      return url.toString();
    },

    parsePodLogsStreamMessage(raw: string): PodLogsStreamMessage | null {
      try {
        const parsed = JSON.parse(raw) as PodLogsStreamMessage;
        return parsed && typeof parsed === "object" && typeof parsed.type === "string" ? parsed : null;
      } catch {
        return null;
      }
    },
  };
}
