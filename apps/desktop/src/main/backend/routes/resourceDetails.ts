import type { IncomingMessage, ServerResponse } from "node:http";
import type { ClusterHelper } from "../clusterClient/helper";
import { type ConfigStore } from "../config/configStore";
import { clusterCommand } from "../kubectl/clusterCommand";
import type { KubectlCommand } from "../kubectl/command";
import type { KubectlRunner } from "../kubectl/runner";
import { requestAbortSignal } from "../requestCancellation";
import { loadNodeDiskMetrics } from "../resources/metrics";
import { normalizeServiceEndpoints } from "../resources/serviceEndpoints";
import type { UsageHistorySampler } from "../resources/usageHistorySampler";
import { decodePathPart, normalizeTailLines, parseBooleanQuery, RequestValidationError, validateIdentifier } from "../validation";
import { writeRouteError } from "./routeErrors";

const TEXT_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const LOGS_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const LOGS_FULL_MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

import { verifyLiveUid } from "./guardedDelete";

type DetailOperation = "yaml" | "describe" | "logs" | "metrics" | "endpoints" | "usage-history";

const POD_RESOURCES = new Set(["pod", "pods", "po"]);

const SERVICE_RESOURCES = new Set(["service", "services", "svc"]);

export interface ResourceDetailsTarget {
  clusterId: string;
  resource: string;
  namespace: string;
  name: string;
  operation: DetailOperation;
}

export interface ResourceDetailsInvocation {
  args: string[];
  timeoutSeconds: number;
  maxOutputBytes: number;
}

export function matchResourceDetailsPath(pathname: string): ResourceDetailsTarget | null {
  const podMatch = pathname.match(/^\/clusters\/([^/]+)\/pods\/([^/]+)\/([^/]+)\/(yaml|describe|logs)$/);
  if (podMatch) {
    return {
      clusterId: decodePathPart(podMatch[1], "cluster_id"),
      resource: "pod",
      namespace: validateIdentifier(decodePathPart(podMatch[2], "namespace"), "namespace"),
      name: validateIdentifier(decodePathPart(podMatch[3], "name"), "name"),
      operation: podMatch[4] as DetailOperation,
    };
  }

  const resourceMatch = pathname.match(/^\/clusters\/([^/]+)\/resources\/([^/]+)\/([^/]+)\/([^/]+)\/(yaml|describe|metrics|endpoints|usage-history)$/);
  if (!resourceMatch) return null;

  const namespaceRaw = decodePathPart(resourceMatch[3], "namespace");
  const namespace = namespaceRaw === "_cluster" ? "_cluster" : validateIdentifier(namespaceRaw, "namespace");

  return {
    clusterId: decodePathPart(resourceMatch[1], "cluster_id"),
    resource: validateIdentifier(decodePathPart(resourceMatch[2], "resource"), "resource", 128).toLowerCase(),
    namespace,
    name: validateIdentifier(decodePathPart(resourceMatch[4], "name"), "name"),
    operation: resourceMatch[5] as DetailOperation,
  };
}

function podLogOptions(requestUrl: string) {
  const url = new URL(requestUrl, "http://127.0.0.1");
  const allLogs = parseBooleanQuery(url.searchParams.get("all"), "all");
  const follow = parseBooleanQuery(url.searchParams.get("follow"), "follow");
  const previous = parseBooleanQuery(url.searchParams.get("previous"), "previous");
  const timestamps = parseBooleanQuery(url.searchParams.get("timestamps"), "timestamps");

  if (follow) {
    throw new RequestValidationError(400, "FOLLOW_LOGS_REQUIRES_STREAM", "HTTP logs endpoint is bounded; KubeDeck uses bounded polling for follow mode");
  }

  const container = url.searchParams.get("container");
  return { tail: allLogs ? -1 : normalizeTailLines(url.searchParams.get("tail")), container: container ? validateIdentifier(container, "container", 253) : "", previous, timestamps };
}

export function buildResourceDetailsInvocation(target: ResourceDetailsTarget, requestUrl: string): ResourceDetailsInvocation {
  if (target.operation === "usage-history") {
    // Usage history is served from what KubeDeck already sampled, so this
    // operation never reaches kubectl and has no invocation to build.
    throw new RequestValidationError(400, "USAGE_HISTORY_NOT_A_COMMAND", "Usage history is served from recorded samples, not from kubectl");
  }

  if (target.operation === "endpoints") {
    if (!SERVICE_RESOURCES.has(target.resource)) {
      throw new RequestValidationError(400, "UNSUPPORTED_RESOURCE_ENDPOINTS", "Resource endpoints are only available for services");
    }
    if (target.namespace === "_cluster") {
      throw new RequestValidationError(400, "UNSUPPORTED_RESOURCE_ENDPOINTS", "Resource endpoints require a namespace");
    }
    // The label selector keeps the payload to the slices of this one service
    // instead of every slice in the namespace.
    return {
      args: ["get", "endpointslices", "-n", target.namespace, "-l", `kubernetes.io/service-name=${target.name}`, "-o", "json"],
      timeoutSeconds: 15,
      maxOutputBytes: 8 * 1024 * 1024,
    };
  }

  if (target.operation === "metrics") {
    if (!["node", "nodes"].includes(target.resource)) {
      throw new RequestValidationError(400, "UNSUPPORTED_RESOURCE_METRICS", "Resource metrics are only available for nodes");
    }
    return {
      args: ["get", `--raw=/api/v1/nodes/${target.name}/proxy/stats/summary`],
      timeoutSeconds: 12,
      maxOutputBytes: 8 * 1024 * 1024,
    };
  }

  if (target.operation === "logs") {
    const { tail, container, previous, timestamps } = podLogOptions(requestUrl);
    const args = ["--request-timeout=20s", "logs", target.name, "-n", target.namespace];
    let timeoutSeconds: number;
    let maxOutputBytes: number;

    if (tail === -1) {
      args.push("--tail=-1");
      timeoutSeconds = 60;
      maxOutputBytes = LOGS_FULL_MAX_OUTPUT_BYTES;
    } else {
      args.push(`--tail=${tail}`);
      timeoutSeconds = 35;
      maxOutputBytes = LOGS_MAX_OUTPUT_BYTES;
    }

    if (container) {
      args.push("-c", container);
    }
    if (previous) args.push("--previous");
    if (timestamps) args.push("--timestamps");

    return { args, timeoutSeconds, maxOutputBytes };
  }

  const args = target.operation === "yaml" ? ["get", target.resource, target.name] : ["describe", target.resource, target.name];

  if (target.namespace !== "_cluster") {
    args.push("-n", target.namespace);
  }
  if (target.operation === "yaml") {
    args.push("-o", "yaml");
  }

  return {
    args,
    timeoutSeconds: 30,
    maxOutputBytes: TEXT_MAX_OUTPUT_BYTES,
  };
}

function writePlainText(response: ServerResponse, body: string): void {
  if (response.destroyed || response.writableEnded) return;
  response.statusCode = 200;
  response.setHeader("Content-Type", "text/plain; charset=utf-8");
  response.setHeader("Content-Length", Buffer.byteLength(body));
  response.end(body);
}

function writeJsonBody(response: ServerResponse, body: unknown): void {
  response.statusCode = 200;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.end(JSON.stringify(body));
}

type TextDetailReader = (operation: "yaml" | "describe", target: ResourceDetailsTarget, command: KubectlCommand, signal: AbortSignal) => Promise<string>;

type EndpointSliceReader = (target: ResourceDetailsTarget, signal: AbortSignal) => Promise<Record<string, unknown>>;

async function executeResourceDetails(
  request: IncomingMessage,
  response: ServerResponse,
  target: ResourceDetailsTarget,
  configStore: ConfigStore,
  runner: KubectlRunner,
  usageHistory: UsageHistorySampler,
  signal: AbortSignal,
  readEndpoints?: EndpointSliceReader,
  readText?: TextDetailReader,
  logHelper?: ClusterHelper,
): Promise<void> {
  if (target.operation === "usage-history") {
    if (!POD_RESOURCES.has(target.resource)) {
      throw new RequestValidationError(400, "UNSUPPORTED_USAGE_HISTORY", "Usage history is only available for pods");
    }
    if (target.namespace === "_cluster") {
      throw new RequestValidationError(400, "UNSUPPORTED_USAGE_HISTORY", "Usage history requires a namespace");
    }
    writeJsonBody(response, usageHistory.history(target.clusterId, target.namespace, target.name));
    return;
  }

  if (target.operation === "metrics") {
    writeJsonBody(response, await loadNodeDiskMetrics(configStore, runner, target.clusterId, target.name, Date.now, new URL(request.url ?? "/", "http://localhost").searchParams.get("uid") ?? ""));
    return;
  }
  if (target.operation === "logs") {
    const uid = new URL(request.url ?? "/", "http://localhost").searchParams.get("uid");
    if (uid) await verifyLiveUid(configStore, runner, { ...target, resource: "pods", uid }, signal);
  }
  if (target.operation === "logs" && logHelper && configStore.load().settings.directApi) {
    const options = podLogOptions(request.url ?? "/");
    configStore.getCluster(target.clusterId);
    const text = await logHelper.getPodLogs(target, options, signal);
    signal.throwIfAborted();
    writePlainText(response, text);
    return;
  }
  const invocation = buildResourceDetailsInvocation(target, request.url ?? "/");
  if (target.operation === "endpoints") {
    if (readEndpoints) configStore.getCluster(target.clusterId);
    const payload = readEndpoints
      ? await readEndpoints(target, signal)
      : await runner.runJson(clusterCommand(configStore, target.clusterId, invocation.args, invocation.timeoutSeconds, invocation.maxOutputBytes), signal);
    const uid = new URL(request.url ?? "/", "http://localhost").searchParams.get("uid");
    writeJsonBody(response, normalizeServiceEndpoints(payload, uid));
    return;
  }
  const command = clusterCommand(configStore, target.clusterId, invocation.args, invocation.timeoutSeconds, invocation.maxOutputBytes);
  const stdout = readText && (target.operation === "yaml" || target.operation === "describe") ? await readText(target.operation, target, command, signal) : (await runner.run(command, signal)).stdout;
  signal.throwIfAborted();
  if (target.operation === "describe") {
    // The describe printer omits the UID. Verify the name still belongs to
    // the selected object after reading, including replacements during the read.
    const uid = new URL(request.url ?? "/", "http://localhost").searchParams.get("uid");
    if (uid) {
      const scope = target.namespace === "_cluster" ? [] : ["-n", target.namespace];
      const args = ["get", target.resource, target.name, ...scope, "-o", "jsonpath={.metadata.uid}"];
      const result = await runner.run(clusterCommand(configStore, target.clusterId, args, 15, 4096), signal);
      signal.throwIfAborted();
      if (result.stdout.trim() !== uid) throw new RequestValidationError(409, "UID_MISMATCH", "Resource identity changed. Reopen the object.");
    }
  }
  if (target.operation === "yaml") response.setHeader("Cache-Control", "no-store");
  writePlainText(response, stdout);
}

export function handleResourceDetailsRequest(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  configStore: ConfigStore,
  runner: KubectlRunner,
  usageHistory: UsageHistorySampler,
  log: (message: string) => void,
  readEndpoints?: EndpointSliceReader,
  readText?: TextDetailReader,
  logHelper?: ClusterHelper,
): boolean {
  if (request.method !== "GET") return false;

  let target: ResourceDetailsTarget | null;
  try {
    target = matchResourceDetailsPath(pathname);
  } catch (error) {
    writeRouteError(response, error, log, { label: "resource details", fallbackCode: "RESOURCE_DETAILS_FAILED", fallbackMessage: "Unable to load resource details" });
    return true;
  }

  if (!target) return false;

  const signal = requestAbortSignal(request, response);
  void executeResourceDetails(request, response, target, configStore, runner, usageHistory, signal, readEndpoints, readText, logHelper).catch((error) => {
    if (!signal.aborted) writeRouteError(response, error, log, { label: "resource details", fallbackCode: "RESOURCE_DETAILS_FAILED", fallbackMessage: "Unable to load resource details" });
  });
  return true;
}
