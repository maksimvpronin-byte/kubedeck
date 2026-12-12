import { errorInfo } from "../errors";
import { KubectlError } from "../kubectl/errors";
import type { GoMetricsReader } from "../kubectl/runner";
import type { ClusterHelper } from "./helper";

const PODS_IN_NAMESPACE = /^\/apis\/metrics\.k8s\.io\/v1beta1\/namespaces\/([a-z0-9-]+)\/pods$/;
const NODE_DISK = /^\/api\/v1\/nodes\/([a-z0-9.-]+)\/proxy\/stats\/summary$/;

export function goMetricsReader(helper: ClusterHelper): GoMetricsReader {
  return async (command, signal, defaultPods) => {
    if (!command.directApi) return null;
    const [verb, flag, value] = command.args;
    let operation: string;
    let namespace = "";
    let node = "";
    if (defaultPods) {
      operation = "pod-metrics";
    } else {
      if (verb !== "get") return null;
      const path = command.args.length === 2 && flag?.startsWith("--raw=") ? flag.slice("--raw=".length) : command.args.length === 3 && flag === "--raw" ? value : null;
      if (!path) return null;
      if (path === "/readyz") operation = "ready";
      else if (path === "/apis/metrics.k8s.io/v1beta1/pods") {
        operation = "pod-metrics";
        namespace = "_all";
      } else if (path === "/apis/metrics.k8s.io/v1beta1/nodes") {
        operation = "node-metrics";
      } else if (path === "/api/v1/resourcequotas") {
        operation = "resource-quotas";
      } else {
        const pods = PODS_IN_NAMESPACE.exec(path);
        const disk = NODE_DISK.exec(path);
        if (pods) {
          operation = "pod-metrics";
          namespace = pods[1];
        } else if (disk) {
          operation = "node-disk";
          node = disk[1];
        } else {
          return null;
        }
      }
    }

    try {
      return await helper.readMetrics(command.clusterId, operation, namespace, node, command, signal);
    } catch (error) {
      if (error instanceof KubectlError) throw error;
      if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw new KubectlError(errorInfo("KUBECTL_CANCELLED", "Metrics request cancelled"));
      }
      throw new KubectlError(errorInfo("METRICS_UNAVAILABLE", "Go Kubernetes metrics could not be read"));
    }
  };
}
