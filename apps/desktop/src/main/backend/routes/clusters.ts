import type { IncomingMessage, ServerResponse } from "node:http";
import type { AuditStore } from "../audit/auditStore";
import { ClusterNotFoundError, ConfigStore, InvalidClusterOrderError } from "../config/configStore";
import { withKubeconfigServer, withKubeconfigServers } from "../config/kubeconfigName";
import { writeError } from "../errors";
import { readJsonBody, RequestBodyError, writeJson } from "../http";
import { clusterCommand, kubeconfigAvailable } from "../kubectl/clusterCommand";
import { KubectlError, writeKubectlError } from "../kubectl/errors";
import type { KubectlRunner } from "../kubectl/runner";
import { isRequestCancelled } from "../requestCancellation";
import { isRecord } from "../validation";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function writeBodyError(response: ServerResponse, error: unknown): boolean {
  if (!(error instanceof RequestBodyError)) return false;
  const statusCode = error.code === "REQUEST_TOO_LARGE" ? 413 : 400;
  writeError(response, statusCode, error.code, error.message);
  return true;
}

function decodeItems(value: Record<string, unknown>): unknown[] {
  return Array.isArray(value.items) ? value.items : [];
}

export function writeClusters(response: ServerResponse, configStore: ConfigStore): void {
  writeJson(response, { clusters: withKubeconfigServers(configStore.listClusters()) });
}

export async function writeReorderClusters(request: IncomingMessage, response: ServerResponse, configStore: ConfigStore, auditStore: AuditStore): Promise<void> {
  try {
    const body = await readJsonBody(request);
    if (!isRecord(body) || !Array.isArray(body.clusterIds) || body.clusterIds.some((clusterId) => typeof clusterId !== "string")) {
      writeError(response, 422, "INVALID_CLUSTER_ORDER", "clusterIds must be an array of strings");
      return;
    }

    const clusters = configStore.reorderClusters(body.clusterIds);
    auditStore.append({
      action: "cluster.reorder",
      status: "success",
      extra: { clusterIds: clusters.map((cluster) => cluster.id) },
    });
    writeJson(response, { clusters: withKubeconfigServers(clusters) });
  } catch (error) {
    if (writeBodyError(response, error)) return;

    const message = errorMessage(error);
    auditStore.append({ action: "cluster.reorder", status: "failed", message });
    if (error instanceof InvalidClusterOrderError) {
      writeError(response, 422, "INVALID_CLUSTER_ORDER", message);
      return;
    }
    writeError(response, 500, "CLUSTER_REORDER_FAILED", "Unable to save cluster order");
  }
}

export async function writeImportCluster(request: IncomingMessage, response: ServerResponse, configStore: ConfigStore, auditStore: AuditStore): Promise<void> {
  try {
    const body = await readJsonBody(request);
    if (!isRecord(body) || typeof body.sourcePath !== "string" || !body.sourcePath) {
      writeError(response, 422, "INVALID_REQUEST", "sourcePath is required");
      return;
    }

    if (body.displayName !== undefined && body.displayName !== null && typeof body.displayName !== "string") {
      writeError(response, 422, "INVALID_REQUEST", "displayName must be a string");
      return;
    }

    const cluster = configStore.importCluster(body.sourcePath, typeof body.displayName === "string" ? body.displayName : undefined);

    auditStore.append({
      action: "cluster.import",
      status: "success",
      clusterId: cluster.id,
      name: cluster.displayName,
    });
    writeJson(response, withKubeconfigServer(cluster));
  } catch (error) {
    if (writeBodyError(response, error)) return;

    const message = errorMessage(error);
    auditStore.append({ action: "cluster.import", status: "failed", message });
    writeError(response, 400, "IMPORT_FAILED", message);
  }
}

export async function writeRenameCluster(request: IncomingMessage, response: ServerResponse, clusterId: string, configStore: ConfigStore, auditStore: AuditStore): Promise<void> {
  try {
    const body = await readJsonBody(request);
    if (!isRecord(body) || typeof body.displayName !== "string") {
      writeError(response, 422, "INVALID_REQUEST", "displayName is required");
      return;
    }

    if (body.railLabel !== undefined && typeof body.railLabel !== "string") {
      writeError(response, 422, "INVALID_REQUEST", "railLabel must be a string");
      return;
    }
    const cluster = configStore.renameCluster(clusterId, body.displayName, body.railLabel);
    auditStore.append({
      action: "cluster.rename",
      status: "success",
      clusterId,
      name: cluster.displayName,
    });
    writeJson(response, withKubeconfigServer(cluster));
  } catch (error) {
    if (writeBodyError(response, error)) return;

    const message = errorMessage(error);
    auditStore.append({ action: "cluster.rename", status: "failed", clusterId, message });

    if (error instanceof ClusterNotFoundError) {
      writeError(response, 404, "CLUSTER_NOT_FOUND", message);
      return;
    }

    writeError(response, 400, "CLUSTER_RENAME_FAILED", message);
  }
}

export async function writeRemoveCluster(response: ServerResponse, clusterId: string, configStore: ConfigStore, auditStore: AuditStore): Promise<void> {
  try {
    const result = configStore.removeCluster(clusterId);

    auditStore.append({
      action: "cluster.remove",
      status: "success",
      clusterId,
      name: result.cluster.displayName,
      extra: { removedManagedFile: result.removedManagedFile },
    });
    writeJson(response, { ok: true });
  } catch (error) {
    const message = errorMessage(error);
    auditStore.append({ action: "cluster.remove", status: "failed", clusterId, message });

    if (error instanceof ClusterNotFoundError) {
      writeError(response, 404, "CLUSTER_NOT_FOUND", message);
      return;
    }

    writeError(response, 500, "CLUSTER_REMOVE_FAILED", message);
  }
}

export type NamespaceReader = (clusterId: string, signal?: AbortSignal) => Promise<Record<string, unknown>>;

export async function writeOpenLastCluster(
  response: ServerResponse,
  configStore: ConfigStore,
  runner: KubectlRunner,
  onOpen?: (clusterId: string) => void,
  read?: NamespaceReader,
  signal?: AbortSignal,
): Promise<void> {
  const cluster = configStore.lastOpenedCluster();
  if (!cluster) {
    writeJson(response, { cluster: null });
    return;
  }

  // Restoring the last cluster on startup is a connection like any other, so
  // the rail shows it green and a disconnect can stop it.
  onOpen?.(cluster.id);
  await writeOpenCluster(response, cluster.id, configStore, runner, read, signal);
}

export async function writeOpenCluster(response: ServerResponse, clusterId: string, configStore: ConfigStore, runner: KubectlRunner, read?: NamespaceReader, signal?: AbortSignal): Promise<void> {
  let cluster;

  try {
    cluster = configStore.getCluster(clusterId);
  } catch (error) {
    if (error instanceof ClusterNotFoundError) {
      writeError(response, 404, "CLUSTER_NOT_FOUND", error.message);
      return;
    }
    throw error;
  }

  if (!kubeconfigAvailable(cluster.kubeconfigPath)) {
    writeError(response, 400, "CLUSTER_UNAVAILABLE", "kubeconfig file is missing");
    return;
  }

  try {
    // The namespace list is the reachability check: it fails the same way
    // `cluster-info` did on a cluster that cannot be reached, and asking both
    // in sequence cost a kubectl process and a credential exchange before the
    // first table could even start loading.
    const namespaces = read ? await read(clusterId, signal) : await runner.runJson(clusterCommand(configStore, clusterId, ["get", "namespaces", "-o", "json"], 30, 64 * 1024 * 1024), signal);

    if (signal?.aborted) return;
    const opened = configStore.markOpened(clusterId);
    writeJson(response, {
      cluster: opened,
      namespaces: decodeItems(namespaces),
    });
  } catch (error) {
    if (isRequestCancelled(error, signal)) return;
    if (error instanceof Error && error.name === "AbortError") {
      writeError(response, 409, "CLUSTER_NOT_CONNECTED", "Cluster is disconnected");
      return;
    }
    if (error instanceof KubectlError) {
      writeKubectlError(response, error);
      return;
    }

    writeError(response, 500, "CLUSTER_OPEN_FAILED", "Unable to open cluster");
  }
}

export async function writeNamespaces(response: ServerResponse, clusterId: string, configStore: ConfigStore, runner: KubectlRunner, read?: NamespaceReader, signal?: AbortSignal): Promise<void> {
  try {
    configStore.getCluster(clusterId);
    const data = read ? await read(clusterId, signal) : await runner.runJson(clusterCommand(configStore, clusterId, ["get", "namespaces", "-o", "json"], 30, 64 * 1024 * 1024), signal);

    writeJson(response, { items: decodeItems(data) });
  } catch (error) {
    if (isRequestCancelled(error, signal)) return;
    if (error instanceof Error && error.name === "AbortError") {
      writeError(response, 409, "CLUSTER_NOT_CONNECTED", "Cluster is disconnected");
      return;
    }
    if (error instanceof ClusterNotFoundError) {
      writeError(response, 404, "CLUSTER_NOT_FOUND", error.message);
      return;
    }

    if (error instanceof KubectlError) {
      writeKubectlError(response, error);
      return;
    }

    writeError(response, 500, "NAMESPACES_FAILED", "Unable to load namespaces");
  }
}
