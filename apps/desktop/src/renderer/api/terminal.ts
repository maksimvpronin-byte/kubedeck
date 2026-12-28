import type { CommandResult, KnownSshHost } from "../types";
import type { OperationConfirmation } from "./confirmation";
import type { ApiTransport } from "./transport";

export function createTerminalApi(client: Pick<ApiTransport, "request" | "socketUrl">) {
  return {
    knownSshHosts(signal?: AbortSignal) {
      return client.request<{ items: KnownSshHost[] }>("/ssh/known-hosts", { signal });
    },

    forgetKnownSshHost(host: string, port: number) {
      return client.request<{ removed: boolean }>("/ssh/known-hosts", { method: "DELETE", body: JSON.stringify({ host, port }) });
    },
    podExec(clusterId: string, namespace: string, name: string, command: string, container?: string, shell = "sh", typedName = "", uid?: string) {
      const confirmation: OperationConfirmation = {
        clusterId,
        action: "exec",
        uid,
        resource: "pods",
        namespace,
        name,
        typedName,
      };
      return client.request<CommandResult>(`/clusters/${clusterId}/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/exec`, {
        method: "POST",
        body: JSON.stringify({ command, container, shell, confirmation }),
      });
    },
    nodeSshUrl(clusterId: string, name: string) {
      const url = client.socketUrl(`/clusters/${clusterId}/nodes/${encodeURIComponent(name)}/ssh`);
      return url.toString();
    },

    podTerminalUrl(clusterId: string, namespace: string, name: string, container?: string, shell = "auto", size?: { cols: number; rows: number }, uid?: string) {
      const url = client.socketUrl(`/clusters/${clusterId}/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/terminal`);
      if (container) url.searchParams.set("container", container);
      if (uid) url.searchParams.set("uid", uid);
      if (shell) url.searchParams.set("shell", shell);
      if (size && Number.isFinite(size.cols) && Number.isFinite(size.rows) && size.cols > 0 && size.rows > 0) {
        url.searchParams.set("cols", String(Math.trunc(size.cols)));
        url.searchParams.set("rows", String(Math.trunc(size.rows)));
      }
      return url.toString();
    },
  };
}
