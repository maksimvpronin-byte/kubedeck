import type { IncomingMessage, ServerResponse } from "node:http";
import { parseAllDocuments } from "yaml";
import type { AuditStore } from "../audit/auditStore";
import { ClusterNotFoundError, type ConfigStore, KubeconfigEditError, MAX_KUBECONFIG_BYTES } from "../config/configStore";
import { hasUniqueProfileNames } from "../config/kubeconfigName";
import { writeError } from "../errors";
import { RequestBodyError, readJsonBody, writeJson } from "../http";
import { confirmationString, decodePathPart, isRecord, RequestValidationError, validateIdentifier } from "../validation";

const MAX_KUBECONFIG_REQUEST_BYTES = 2 * 1024 * 1024;

export interface ClusterKubeconfigTarget {
  clusterId: string;
  operation: "read" | "write";
}

export function matchClusterKubeconfigRoute(method: string | undefined, pathname: string): ClusterKubeconfigTarget | null {
  const match = pathname.match(/^\/clusters\/([^/]+)\/kubeconfig$/);
  if (!match) return null;
  if (method !== "GET" && method !== "PUT") return null;

  return {
    clusterId: validateIdentifier(decodePathPart(match[1], "cluster_id"), "cluster_id", 128),
    operation: method === "GET" ? "read" : "write",
  };
}

function parseErrorMessage(error: unknown): string {
  const candidate = error as { linePos?: Array<{ line?: number }> };
  const line = candidate?.linePos?.[0]?.line;
  return typeof line === "number" ? `Kubeconfig cannot be parsed at line ${line}` : "Kubeconfig cannot be parsed";
}

// A kubeconfig that parses but has no clusters or contexts would leave KubeDeck
// with a cluster it can never open again, so the shape is checked before the
// previous content is replaced.
export function validateKubeconfigDocument(content: string): { contexts: number; clusters: number } {
  if (!content.trim()) {
    throw new KubeconfigEditError("INVALID_KUBECONFIG", "Kubeconfig must not be empty");
  }

  let documents: ReturnType<typeof parseAllDocuments>;
  try {
    documents = parseAllDocuments(content, { uniqueKeys: true });
  } catch (error) {
    throw new KubeconfigEditError("INVALID_KUBECONFIG", parseErrorMessage(error));
  }

  for (const document of documents) {
    if (document.errors.length > 0) {
      throw new KubeconfigEditError("INVALID_KUBECONFIG", parseErrorMessage(document.errors[0]));
    }
  }

  const parsed = documents.filter((document) => document.contents !== null);
  if (parsed.length !== 1) {
    throw new KubeconfigEditError("INVALID_KUBECONFIG", "Kubeconfig must contain exactly one YAML document");
  }

  let value: unknown;
  try {
    value = parsed[0].toJS({ maxAliasCount: 100 });
  } catch (error) {
    throw new KubeconfigEditError("INVALID_KUBECONFIG", parseErrorMessage(error));
  }

  if (!isRecord(value)) {
    throw new KubeconfigEditError("INVALID_KUBECONFIG", "Kubeconfig must be a YAML object");
  }

  if (value.apiVersion !== undefined && value.apiVersion !== "v1") throw new KubeconfigEditError("INVALID_KUBECONFIG", "Unsupported kubeconfig apiVersion");
  const kind = typeof value.kind === "string" ? value.kind.trim() : "";
  if (kind && kind !== "Config") {
    throw new KubeconfigEditError("INVALID_KUBECONFIG", "Kubeconfig kind must be Config");
  }

  if (!Array.isArray(value.clusters) || value.clusters.length === 0) {
    throw new KubeconfigEditError("INVALID_KUBECONFIG", "Kubeconfig must define at least one cluster");
  }
  if (!Array.isArray(value.contexts) || value.contexts.length === 0) {
    throw new KubeconfigEditError("INVALID_KUBECONFIG", "Kubeconfig must define at least one context");
  }
  if (value.users !== undefined && !Array.isArray(value.users)) {
    throw new KubeconfigEditError("INVALID_KUBECONFIG", "Kubeconfig users must be a list");
  }

  // Match the Go client's selection before replacing the working copy.
  // Other contexts may use credentials unavailable on this machine.
  const current = value["current-context"];
  if (typeof current !== "string" || !current.trim()) throw new KubeconfigEditError("INVALID_KUBECONFIG", "Kubeconfig must select a current-context");
  const contexts = value.contexts.filter((entry) => isRecord(entry) && entry.name === current);
  const context = contexts[0]?.context;
  if (contexts.length !== 1 || !isRecord(context) || typeof context.cluster !== "string" || !context.cluster.trim()) {
    throw new KubeconfigEditError("INVALID_KUBECONFIG", "current-context must identify one context with a cluster");
  }
  // client-go builds maps for all entries before selecting a context.
  // Even duplicate names in inactive entries prevent the profile from loading.
  const users = Array.isArray(value.users) ? value.users : [];
  if (!hasUniqueProfileNames(value)) {
    throw new KubeconfigEditError("INVALID_KUBECONFIG", "Cluster, context and user names must be unique within each list.");
  }
  if (context.user != null && context.user !== "" && !users.some((entry) => isRecord(entry) && entry.name === context.user && isRecord(entry.user))) {
    throw new KubeconfigEditError("INVALID_KUBECONFIG", "The selected context must reference an existing user.");
  }
  const clusters = value.clusters.filter((entry) => isRecord(entry) && entry.name === context.cluster);
  const cluster = clusters[0]?.cluster;
  if (clusters.length !== 1 || !isRecord(cluster) || typeof cluster.server !== "string" || !cluster.server.trim()) {
    throw new KubeconfigEditError("INVALID_KUBECONFIG", "The selected context must identify one cluster with an API server");
  }
  if (cluster["insecure-skip-tls-verify"] === true && (cluster["certificate-authority"] || cluster["certificate-authority-data"]))
    throw new KubeconfigEditError("INVALID_KUBECONFIG", "Cannot combine a certificate authority with insecure-skip-tls-verify");
  for (const entry of [...value.clusters, ...(Array.isArray(value.users) ? value.users : [])]) {
    if (!isRecord(entry)) continue;
    const section = entry.cluster ?? entry.user;
    if (!isRecord(section)) continue;
    for (const key of ["certificate-authority-data", "client-certificate-data", "client-key-data"]) {
      const raw = section[key];
      if (raw == null) continue;
      if (typeof raw !== "string" || Buffer.from(raw, "base64").toString("base64") !== raw.replace(/[\r\n]/g, ""))
        throw new KubeconfigEditError("INVALID_KUBECONFIG", key + " must contain valid Base64.");
    }
  }
  return { contexts: value.contexts.length, clusters: value.clusters.length };
}

function writeKubeconfigError(response: ServerResponse, error: unknown, log: (message: string) => void, action: string, auditStore: AuditStore, clusterId: string): void {
  const message = error instanceof Error ? error.message : String(error);
  auditStore.append({ action, status: "failed", clusterId, message });

  if (error instanceof ClusterNotFoundError) {
    writeError(response, 404, "CLUSTER_NOT_FOUND", message);
    return;
  }
  if (error instanceof KubeconfigEditError) {
    writeError(response, error.code === "KUBECONFIG_CONFLICT" ? 409 : error.code === "KUBECONFIG_TOO_LARGE" ? 413 : error.code === "KUBECONFIG_UNREADABLE" ? 404 : 400, error.code, message);
    return;
  }
  if (error instanceof RequestValidationError) {
    writeError(response, error.statusCode, error.code, error.message);
    return;
  }
  if (error instanceof RequestBodyError) {
    writeError(response, error.code === "REQUEST_TOO_LARGE" ? 413 : 400, error.code, error.message);
    return;
  }

  log(`gateway kubeconfig route failed: ${message}`);
  writeError(response, 500, "KUBECONFIG_FAILED", "Unable to read or write the cluster kubeconfig");
}

async function readKubeconfig(response: ServerResponse, clusterId: string, configStore: ConfigStore, auditStore: AuditStore): Promise<void> {
  const cluster = configStore.getCluster(clusterId);
  const kubeconfig = configStore.readKubeconfig(clusterId);

  // Only metadata is audited: the file itself holds cluster credentials.
  auditStore.append({
    action: "cluster.kubeconfig.read",
    status: "success",
    clusterId,
    name: cluster.displayName,
    extra: { sizeBytes: kubeconfig.sizeBytes, editable: kubeconfig.editable },
  });

  writeJson(response, {
    clusterId,
    displayName: cluster.displayName,
    path: kubeconfig.path,
    editable: kubeconfig.editable,
    maxBytes: MAX_KUBECONFIG_BYTES,
    content: kubeconfig.content,
    revision: kubeconfig.revision,
  });
}

async function saveKubeconfig(
  request: IncomingMessage,
  response: ServerResponse,
  clusterId: string,
  configStore: ConfigStore,
  auditStore: AuditStore,
  onKubeconfigChanged: (clusterId: string) => Promise<void>,
): Promise<void> {
  const body = await readJsonBody(request, MAX_KUBECONFIG_REQUEST_BYTES);
  const cluster = configStore.getCluster(clusterId);
  if (!isRecord(body) || typeof body.content !== "string") {
    throw new RequestValidationError(422, "INVALID_BODY", "content must be a string");
  }

  const confirmation = isRecord(body.confirmation) ? body.confirmation : {};
  if (confirmationString(confirmation.typedName).trim() !== cluster.displayName) {
    throw new RequestValidationError(422, "CONFIRMATION_REQUIRED", "Type the cluster name to confirm the kubeconfig change");
  }

  let identity: { displayName: string; railLabel: string } | undefined;
  if (body.identity !== undefined) {
    const fields = body.identity;
    if (!isRecord(fields) || typeof fields.displayName !== "string" || !fields.displayName.trim() || typeof fields.railLabel !== "string") {
      throw new RequestValidationError(422, "INVALID_BODY", "Cluster name and sidebar label must be strings");
    }
    identity = { displayName: fields.displayName, railLabel: fields.railLabel };
  }
  const shape = validateKubeconfigDocument(body.content);
  let replaced = false;
  let cleanupFailed = false;
  let written: ReturnType<ConfigStore["writeKubeconfig"]>;
  try {
    written = configStore.writeKubeconfig(clusterId, body.content, typeof body.revision === "string" ? body.revision : "", identity, () => {
      replaced = true;
    });
  } finally {
    // Even a rolled-back replacement may have been observed by a live client.
    if (replaced) {
      try {
        await onKubeconfigChanged(clusterId);
      } catch {
        cleanupFailed = true;
      }
    }
  }

  auditStore.append({
    action: "cluster.kubeconfig.update",
    status: "success",
    clusterId,
    name: cluster.displayName,
    extra: { cleanupFailed, sizeBytes: written.sizeBytes, clusters: shape.clusters, contexts: shape.contexts },
  });

  if (cleanupFailed) auditStore.append({ action: "cluster.kubeconfig.cleanup", status: "failed", clusterId, message: "Saved kubeconfig. Session cleanup incomplete." });
  writeJson(response, { ok: true, cluster: written.cluster, path: written.path, ...(cleanupFailed ? { cleanupFailed: true } : {}) });
}

export function handleClusterKubeconfigRequest(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  configStore: ConfigStore,
  auditStore: AuditStore,
  onKubeconfigChanged: (clusterId: string) => Promise<void>,
  log: (message: string) => void,
): boolean {
  let target: ClusterKubeconfigTarget | null = null;
  try {
    target = matchClusterKubeconfigRoute(request.method, pathname);
  } catch (error) {
    if (!pathname.endsWith("/kubeconfig")) return false;
    writeKubeconfigError(response, error, log, "cluster.kubeconfig.read", auditStore, "");
    return true;
  }
  if (!target) return false;

  const clusterId = target.clusterId;
  const action = target.operation === "read" ? "cluster.kubeconfig.read" : "cluster.kubeconfig.update";
  const run = target.operation === "read" ? readKubeconfig(response, clusterId, configStore, auditStore) : saveKubeconfig(request, response, clusterId, configStore, auditStore, onKubeconfigChanged);

  void run.catch((error) => writeKubeconfigError(response, error, log, action, auditStore, clusterId));
  return true;
}
