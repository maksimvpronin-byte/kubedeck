import type { ErrorInfo } from "../types";
import type { OperationConfirmation } from "./confirmation";
import type { ApiTransport } from "./transport";

export interface BulkActionTarget {
  podUids?: string[];
  uid?: string;
  namespace: string;
  name: string;
  labels?: { set: Record<string, string>; remove: string[]; expected?: Record<string, string | null> };
}

export interface BulkActionResult {
  namespace: string;
  name: string;
  ok: boolean;
  error?: ErrorInfo;
}

export function createResourceActionsApi(client: Pick<ApiTransport, "request">) {
  return {
    dryRunYaml(clusterId: string, yaml: string, signal?: AbortSignal) {
      return client.request<string>(`/clusters/${clusterId}/yaml/dry-run`, { method: "POST", signal, body: JSON.stringify({ yaml }) });
    },

    applyYaml(clusterId: string, yaml: string, namespace: string, name: string, typedName: string, original: { kind: string; apiVersion: string; uid?: string }) {
      const confirmation: OperationConfirmation = {
        clusterId,
        action: "apply",
        ...original,
        resource: "yaml",
        namespace: namespace || "_cluster",
        name,
        typedName,
      };
      return client.request<string>(`/clusters/${clusterId}/yaml/apply`, { method: "PUT", body: JSON.stringify({ yaml, confirmation }) });
    },

    resourceAction(
      clusterId: string,
      resource: string,
      namespace: string,
      name: string,
      action: string,
      options: { uid?: string; generation?: number; replicas?: number; typedName?: string; jobName?: string; labels?: { set: Record<string, string>; remove: string[] } } = {},
    ) {
      const { replicas, typedName = "", jobName, labels } = options;
      const confirmation: OperationConfirmation = {
        clusterId,
        action,
        uid: options.uid,
        generation: options.generation,
        resource: resource.toLowerCase(),
        namespace: namespace || "_cluster",
        name,
        typedName,
      };
      return client.request<string>(`/clusters/${clusterId}/resources/${encodeURIComponent(resource)}/${encodeURIComponent(namespace || "_cluster")}/${encodeURIComponent(name)}/action`, {
        method: "POST",
        body: JSON.stringify({ action, replicas, jobName, labels, confirmation }),
      });
    },

    // One request for many objects of one kind; every object comes back with its
    // own result, so one refusal does not hide what happened to the rest.
    bulkResourceAction(clusterId: string, resource: string, action: string, targets: BulkActionTarget[]) {
      const confirmation = {
        clusterId,
        action,
        resource: resource.toLowerCase(),
        targets: targets.map(({ namespace, name, uid }) => ({ uid, namespace: namespace || "_cluster", name })),
      };
      return client.request<{ results: BulkActionResult[] }>(`/clusters/${clusterId}/resources/${encodeURIComponent(resource)}/bulk-action`, {
        method: "POST",
        body: JSON.stringify({ action, targets: targets.map((target) => ({ ...target, namespace: target.namespace || "_cluster" })), confirmation }),
      });
    },
  };
}
