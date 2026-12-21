import { spawn } from "node:child_process";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { DirectApiTransport } from "./api/directApi";
import { AuditStore } from "./audit/auditStore";
import { isAllowedOrigin, isAuthorized, requestOrigin, requestToken, websocketToken, writePolicyViolation } from "./auth";
import { clearAggregateSourceCache } from "./cache/aggregateSourceCache";
import { ResourceSnapshotCache } from "./cache/resourceSnapshotCache";
import { ClusterHelper, kubeconfigRevision } from "./clusterClient/helper";
import { goMetricsReader } from "./clusterClient/metrics";
import { ClusterConnectionRegistry } from "./clusterConnections";
import { ConfigStore } from "./config/configStore";
import { writeError } from "./errors";
import { writeJson } from "./http";
import { clusterCommand } from "./kubectl/clusterCommand";
import { KubectlRunner, type SpawnProcess } from "./kubectl/runner";
import { PodLogsWebSocketServer, podLogsArgs } from "./logs/podLogsWebSocket";
import { PortForwardManager } from "./portForward/portForwardManager";
import { requestAbortSignal } from "./requestCancellation";
import { clearCustomListEndpoints } from "./resources/customListPaths";
import { clearNodeDiskMetricsCache } from "./resources/metrics";
import { UsageHistorySampler } from "./resources/usageHistorySampler";
import { writeAppInfo } from "./routes/appInfo";
import { writeAudit } from "./routes/audit";
import { handleBulkResourceActionRequest } from "./routes/bulkResourceActions";
import { type ClusterLiveSessions, handleClusterDisconnectRequest } from "./routes/clusterConnection";
import { handleClusterKubeconfigRequest } from "./routes/clusterKubeconfig";
import { type NamespaceReader, writeClusters, writeImportCluster, writeNamespaces, writeOpenCluster, writeRemoveCluster, writeRenameCluster, writeReorderClusters } from "./routes/clusters";
import { writeConfig, writeSettings } from "./routes/config";
import { handleDeploymentLogsRequest } from "./routes/deploymentLogs";
import { verifyLiveUid } from "./routes/guardedDelete";
import { writeHealth } from "./routes/health";
import { writeKubectlStatus } from "./routes/kubectl";
import { handleLlmRequest } from "./routes/llm";
import { writeMigrationStatus } from "./routes/migrationStatus";
import { handleOverviewRequest } from "./routes/overview";
import { handlePodExecRequest } from "./routes/podExec";
import { handlePodUsageRequest } from "./routes/podUsage";
import { handlePortForwardRequest } from "./routes/portForward";
import { handleProblemsRequest } from "./routes/problems";
import { handleRelatedResourcesRequest } from "./routes/relatedResources";
import { handleResourceActionRequest } from "./routes/resourceActions";
import { handleResourceDetailsRequest } from "./routes/resourceDetails";
import { clearResourceDefinitionCache, handleResourceDiscoveryEventsRequest } from "./routes/resourceDiscoveryEvents";
import { handleResourceListRequest } from "./routes/resourceLists";
import { handleSearchRequest } from "./routes/search";
import { handleSecretRequest } from "./routes/secrets";
import { handleSshHostKeyRequest } from "./routes/sshHostKeys";
import { handleWatchRequest, watchArgs } from "./routes/watch";
import { handleYamlRequest } from "./routes/yaml";
import { MemorySecretStore } from "./security/memorySecretStore";
import type { SecretStore } from "./security/secretStore";
import { NodeSshWebSocketServer } from "./ssh/nodeSshWebSocket";
import { SshHostKeyStore } from "./ssh/sshHostKeyStore";
import { PodTerminalWebSocketServer } from "./terminal/podTerminalWebSocket";
import type { GatewayHandle, GatewayOptions } from "./types";
import { ResourceWatchEventHub } from "./watch/eventHub";
import { type ApiWatchSource, WatchManager } from "./watch/watchManager";
import { ResourceWatchWebSocketServer } from "./watch/webSocket";

const ALLOWED_METHODS = "GET,POST,PUT,PATCH,DELETE,OPTIONS";
const ALLOWED_HEADERS = "Content-Type,X-KubeDeck-Token";

interface GatewayServices {
  clusterHelper: ClusterHelper | null;
  readNamespaces?: NamespaceReader;
  configStore: ConfigStore;
  auditStore: AuditStore;
  kubectlRunner: KubectlRunner;
  directApi: DirectApiTransport | null;
  resourceCache: ResourceSnapshotCache;
  watchManager: WatchManager;
  usageHistory: UsageHistorySampler;
  portForwardManager: PortForwardManager;
  terminalWebSocket: PodTerminalWebSocketServer;
  logsWebSocket: PodLogsWebSocketServer;
  sshWebSocket: NodeSshWebSocketServer;
  sshHostKeys: SshHostKeyStore;
  secretStore: SecretStore;
  connections: ClusterConnectionRegistry;
}

function applyCors(request: IncomingMessage, response: ServerResponse): boolean {
  const origin = requestOrigin(request);
  if (!isAllowedOrigin(origin)) {
    writeError(response, 403, "ORIGIN_NOT_ALLOWED", "Request origin is not allowed");
    return false;
  }

  if (origin) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
    response.setHeader("Access-Control-Allow-Methods", ALLOWED_METHODS);
    response.setHeader("Access-Control-Allow-Headers", ALLOWED_HEADERS);
  }

  return true;
}

// Everything that answers from a cached read of the cluster. They are cleared
// together, because a snapshot of one kind is no more valid than a snapshot of
// another once the cluster underneath them has changed.
function clearClusterReadCaches(clusterId?: string): void {
  clearResourceDefinitionCache(clusterId);
  clearCustomListEndpoints(clusterId);
  clearAggregateSourceCache(clusterId);
}

function requestPath(request: IncomingMessage): string {
  return new URL(request.url ?? "/", "http://127.0.0.1").pathname;
}

function decodePathPart(value: string, response: ServerResponse): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    writeError(response, 400, "INVALID_CLUSTER_ID", "Cluster id is not valid URL encoding");
    return null;
  }
}

// Everything that is bound to a cluster endpoint: live sessions and cached
// data become invalid as soon as the cluster is removed or its kubeconfig is
// rewritten.
function clusterLiveSessions(services: GatewayServices, clusterId: string): ClusterLiveSessions {
  return {
    watches: services.watchManager.clusterSessionCount(clusterId),
    portForwards: services.portForwardManager.clusterSessionCount(clusterId),
    terminals: services.terminalWebSocket.clusterSessionCount(clusterId),
    sshSessions: services.sshWebSocket.clusterSessionCount(clusterId),
  };
}

async function openCluster(services: GatewayServices, requestedId: string | null, request: IncomingMessage, response: ServerResponse) {
  const { connections, configStore, clusterHelper } = services;
  const clusterId = requestedId ?? configStore.lastOpenedCluster()?.id;
  if (!clusterId) {
    writeJson(response, { cluster: null });
    return;
  }
  const path = configStore.listClusters().find((item) => item.id === clusterId)?.kubeconfigPath;
  if (connections.profileChanged(clusterId)) {
    writeError(response, 409, "KUBECONFIG_CHANGED", "Kubeconfig changed. Disconnect and reconnect.");
    return;
  }
  const revision = path && kubeconfigRevision(path);
  const profileChanged = () => !path || !revision || configStore.listClusters().find((item) => item.id === clusterId)?.kubeconfigPath !== path || kubeconfigRevision(path) !== revision;
  const attempt = connections.beginOpen(clusterId, profileChanged);
  try {
    // The helper needs a profile to check reachability. Public cluster routes
    // remain closed until the namespace read has succeeded.
    if (clusterHelper && clusterExists(services, clusterId)) clusterHelper.connectCluster(clusterId, configStore.getCluster(clusterId).kubeconfigPath);
    await writeOpenCluster(response, clusterId, configStore, services.kubectlRunner, services.readNamespaces, requestAbortSignal(request, response), () => {
      if (profileChanged()) {
        throw new DOMException("Profile changed during connection", "AbortError");
      }
      return attempt.commit((remember) => (remember ? configStore.markOpened(clusterId) : configStore.getCluster(clusterId)));
    });
  } finally {
    if (attempt.release()) clusterHelper?.disconnectCluster(clusterId);
  }
}

async function releaseClusterRuntime(services: GatewayServices, clusterId: string, reason: string): Promise<void> {
  // The registry is cleared first so a list load racing with the teardown
  // cannot start a fresh sampler behind it.
  services.connections.disconnect(clusterId);
  services.clusterHelper?.disconnectCluster(clusterId);
  const results = await Promise.allSettled(
    [
      async () => services.logsWebSocket.stopCluster(clusterId),
      async () => services.watchManager.stopCluster(clusterId),
      async () => services.usageHistory.forgetCluster(clusterId),
      async () => services.portForwardManager.stopCluster(clusterId),
      async () => services.terminalWebSocket.stopCluster(clusterId),
      async () => services.sshWebSocket.stopCluster(clusterId),
    ].map((stop) => stop()),
  );
  services.resourceCache.clear(clusterId, reason);
  clearClusterReadCaches(clusterId);
  clearNodeDiskMetricsCache(clusterId);
  if (results.some((result) => result.status === "rejected")) throw new Error("Cluster session cleanup incomplete");
}

// A disconnected cluster must be unreachable, not merely unwatched. Gating
// each route separately would work until the next route was added and nobody
// remembered, so everything under /clusters/{id}/... is refused by default and
// the exceptions are named here.
//
// `open` is how a cluster is connected in the first place, `disconnect` has to
// stay idempotent, and the kubeconfig is exactly what someone edits while the
// cluster is not reachable.
const CONNECTION_EXEMPT_SEGMENTS = new Set(["open", "disconnect", "kubeconfig"]);

export function clusterRouteRequiringConnection(pathname: string): string | null {
  const match = pathname.match(/^\/clusters\/([^/]+)\/([^/?]+)/);
  if (!match) return null;
  const [, clusterId, segment] = match;
  if (clusterId === "last" || clusterId === "import" || clusterId === "order") return null;
  if (CONNECTION_EXEMPT_SEGMENTS.has(segment)) return null;
  return decodeURIComponent(clusterId);
}

function clusterExists(services: GatewayServices, clusterId: string): boolean {
  try {
    services.configStore.getCluster(clusterId);
    return true;
  } catch {
    return false;
  }
}

function handleRequest(request: IncomingMessage, response: ServerResponse, options: GatewayOptions, services: GatewayServices): void {
  if (!applyCors(request, response)) return;

  if (request.method === "OPTIONS") {
    response.statusCode = 204;
    response.end();
    return;
  }

  const pathname = requestPath(request);

  if (request.method === "GET" && pathname === "/health") {
    writeHealth(response, options.appVersion);
    return;
  }

  if (!isAuthorized(requestToken(request), options.sessionToken)) {
    writeError(response, 401, "UNAUTHORIZED", "KubeDeck session token is missing or invalid");
    return;
  }

  const guardedCluster = clusterRouteRequiringConnection(pathname);
  // A cluster that does not exist is not connected either, but answering
  // "disconnected" for a typo hides the real problem. Unknown ids fall through
  // so the route itself can report CLUSTER_NOT_FOUND.
  if (guardedCluster !== null && clusterExists(services, guardedCluster) && !services.connections.isConnected(guardedCluster)) {
    writeError(response, 409, "CLUSTER_NOT_CONNECTED", "Cluster is disconnected. Connect it before using this cluster.");
    return;
  }

  if (guardedCluster && services.connections.profileChanged(guardedCluster)) {
    writeError(response, 409, "KUBECONFIG_CHANGED", "Kubeconfig changed. Disconnect and reconnect.");
    return;
  }
  if (guardedCluster && ["POST", "PUT", "DELETE"].includes(request.method ?? "")) {
    const run = () => dispatch(request, response, options, services, pathname);
    services.connections.withSession(guardedCluster, () => {
      if (services.clusterHelper) services.clusterHelper.withGeneration(guardedCluster, run);
      else run();
    });
    return;
  }
  dispatch(request, response, options, services, pathname);
}
function dispatch(request: IncomingMessage, response: ServerResponse, options: GatewayOptions, services: GatewayServices, pathname: string) {
  if (request.method === "GET" && pathname === "/migration/status") {
    void (async () => {
      const helper = await services.clusterHelper?.status();
      await writeMigrationStatus(
        response,
        options,
        services.watchManager.activeCount(),
        services.terminalWebSocket.activeCount(),
        services.sshWebSocket.activeCount(),
        services.portForwardManager.activeCount(),
        helper,
        services.configStore.load().settings.directApi,
      );
    })().catch((error) => {
      options.log(`gateway migration status failed: ${String(error)}`);
      writeError(response, 500, "MIGRATION_STATUS_FAILED", "Unable to build migration status");
    });
    return;
  }

  if (request.method === "GET" && pathname === "/app/info") {
    try {
      writeAppInfo(response, options, services.configStore);
    } catch (error) {
      options.log(`gateway app info failed: ${String(error)}`);
      writeError(response, 500, "APP_INFO_FAILED", "Unable to read application information");
    }
    return;
  }

  if (request.method === "GET" && pathname === "/config") {
    try {
      writeConfig(response, services.configStore, services.connections.list());
    } catch (error) {
      options.log(`gateway config read failed: ${String(error)}`);
      writeError(response, 500, "CONFIG_READ_FAILED", "Unable to read application config");
    }
    return;
  }

  if (request.method === "PUT" && pathname === "/settings") {
    void writeSettings(
      request,
      response,
      services.configStore,
      services.auditStore,
      services.secretStore,
      () => services.connections.list(),
      async () => {
        const stopped = services.watchManager.stopAll(false);
        services.resourceCache.clear(undefined, "settings.directApi");
        for (const id of services.connections.list()) {
          clearClusterReadCaches(id);
          clearNodeDiskMetricsCache(id);
        }
        await stopped;
      },
    ).catch((error) => {
      options.log(`gateway settings update failed: ${String(error)}`);
      writeError(response, 500, "SETTINGS_UPDATE_FAILED", "Unable to update settings");
    });
    return;
  }

  if (request.method === "GET" && pathname === "/audit") {
    writeAudit(request.url, response, services.auditStore);
    return;
  }

  if (handleSshHostKeyRequest(request, response, pathname, services.sshHostKeys, services.auditStore, options.log)) {
    return;
  }

  if (request.method === "GET" && pathname === "/kubectl/status") {
    void writeKubectlStatus(response, services.configStore, services.kubectlRunner).catch((error) => {
      options.log(`gateway kubectl status failed: ${String(error)}`);
      writeError(response, 500, "KUBECTL_STATUS_FAILED", "Unable to read kubectl status");
    });
    return;
  }

  if (request.method === "GET" && pathname === "/clusters") {
    try {
      writeClusters(response, services.configStore);
    } catch (error) {
      options.log(`gateway cluster list failed: ${String(error)}`);
      writeError(response, 500, "CLUSTER_LIST_FAILED", "Unable to read clusters");
    }
    return;
  }

  if (request.method === "POST" && pathname === "/clusters/import") {
    void writeImportCluster(request, response, services.configStore, services.auditStore).catch((error) => {
      options.log(`gateway cluster import failed: ${String(error)}`);
      writeError(response, 500, "IMPORT_FAILED", "Unable to import cluster");
    });
    return;
  }

  if (request.method === "PUT" && pathname === "/clusters/order") {
    void writeReorderClusters(request, response, services.configStore, services.auditStore).catch((error) => {
      options.log(`gateway cluster reorder failed: ${String(error)}`);
      writeError(response, 500, "CLUSTER_REORDER_FAILED", "Unable to save cluster order");
    });
    return;
  }

  if (request.method === "POST" && pathname === "/clusters/last/open") {
    void openCluster(services, null, request, response).catch((error) => {
      options.log(`gateway last cluster open failed: ${String(error)}`);
      writeError(response, 500, "CLUSTER_OPEN_FAILED", "Unable to open last cluster");
    });
    return;
  }

  const openClusterMatch = pathname.match(/^\/clusters\/([^/]+)\/open$/);
  if (request.method === "POST" && openClusterMatch) {
    const clusterId = decodePathPart(openClusterMatch[1], response);
    if (clusterId === null) return;

    void openCluster(services, clusterId, request, response).catch((error) => {
      options.log(`gateway cluster open failed cluster=${clusterId}: ${String(error)}`);
      writeError(response, 500, "CLUSTER_OPEN_FAILED", "Unable to open cluster");
    });
    return;
  }

  const namespacesMatch = pathname.match(/^\/clusters\/([^/]+)\/namespaces$/);
  if (request.method === "GET" && namespacesMatch) {
    const clusterId = decodePathPart(namespacesMatch[1], response);
    if (clusterId === null) return;

    void writeNamespaces(response, clusterId, services.configStore, services.kubectlRunner, services.readNamespaces, requestAbortSignal(request, response)).catch((error) => {
      options.log(`gateway namespaces failed cluster=${clusterId}: ${String(error)}`);
      writeError(response, 500, "NAMESPACES_FAILED", "Unable to load namespaces");
    });
    return;
  }

  if (
    handleClusterKubeconfigRequest(
      request,
      response,
      pathname,
      services.configStore,
      services.auditStore,
      (clusterId) => releaseClusterRuntime(services, clusterId, "cluster.kubeconfig.update"),
      options.log,
    )
  ) {
    return;
  }

  const clusterMatch = pathname.match(/^\/clusters\/([^/]+)$/);
  if (clusterMatch && (request.method === "PATCH" || request.method === "DELETE")) {
    const clusterId = decodePathPart(clusterMatch[1], response);
    if (clusterId === null) return;

    if (request.method === "PATCH") {
      void writeRenameCluster(request, response, clusterId, services.configStore, services.auditStore).catch((error) => {
        options.log(`gateway cluster rename failed: ${String(error)}`);
        writeError(response, 500, "CLUSTER_RENAME_FAILED", "Unable to rename cluster");
      });
      return;
    }

    void (async () => {
      await releaseClusterRuntime(services, clusterId, "cluster.remove");
      services.connections.forget(clusterId);
      await writeRemoveCluster(response, clusterId, services.configStore, services.auditStore);
    })().catch((error) => {
      options.log(`gateway cluster remove failed: ${String(error)}`);
      writeError(response, 500, "CLUSTER_REMOVE_FAILED", "Unable to remove cluster");
    });
    return;
  }

  if (handlePortForwardRequest(request, response, pathname, services.configStore, services.auditStore, services.portForwardManager, options.log)) {
    return;
  }

  if (handleWatchRequest(request, response, pathname, services.configStore, services.watchManager, (clusterId) => services.connections.isConnected(clusterId), options.log)) {
    return;
  }

  const helper = services.kubectlRunner.helper;
  if (handleOverviewRequest(request, response, pathname, services.configStore, services.kubectlRunner, options.log, helper)) {
    return;
  }
  if (handleProblemsRequest(request, response, pathname, services.configStore, services.kubectlRunner, options.log, helper)) {
    return;
  }
  if (handleSearchRequest(request, response, pathname, services.configStore, services.kubectlRunner, options.log, helper)) {
    return;
  }
  if (handleLlmRequest(request, response, pathname, services.configStore, services.secretStore, options.log)) {
    return;
  }
  if (handleRelatedResourcesRequest(request, response, pathname, services.configStore, services.kubectlRunner, options.log, helper)) {
    return;
  }
  if (handlePodUsageRequest(request, response, pathname, services.configStore, services.usageHistory, options.log)) {
    return;
  }

  if (
    handleClusterDisconnectRequest(
      request,
      response,
      pathname,
      services.configStore,
      {
        countSessions: (clusterId) => clusterLiveSessions(services, clusterId),
        release: (clusterId) => releaseClusterRuntime(services, clusterId, "cluster.disconnect"),
      },
      options.log,
    )
  ) {
    return;
  }

  let directReads: boolean | undefined;
  const directEnabled = () => (directReads ??= services.configStore.load().settings.directApi);
  if (
    handleResourceListRequest(
      request,
      response,
      pathname,
      services.configStore,
      services.kubectlRunner,
      services.resourceCache,
      clearClusterReadCaches,
      services.usageHistory,
      (clusterId) => services.connections.isConnected(clusterId),
      options.log,
      (clusterId, resource, namespace, signal) =>
        services.connections.isConnected(clusterId)
          ? services.watchManager.listFromApiWatch(clusterCommand(services.configStore, clusterId, watchArgs(resource, namespace), 0, 0), resource, namespace, signal)
          : services.watchManager.listSnapshot(clusterId, resource, namespace),
      helper && directEnabled()
        ? (target, signal) => {
            if (!services.configStore.load().settings.directApi) throw new Error("Go lists require the Go helper and direct Kubernetes API reads");
            return helper.listObjects(target.clusterId, target.resource, target.namespace, signal);
          }
        : undefined,
      helper ? (clusterId) => helper.clusterSignal(clusterId) : undefined,
    )
  ) {
    return;
  }

  if (handlePodExecRequest(request, response, pathname, services.configStore, services.auditStore, services.kubectlRunner, options.log)) {
    return;
  }

  const invalidateMutation = async (clusterId: string) => {
    services.resourceCache.clear(clusterId, "mutation");
    services.watchManager.noteMutation(clusterId);
    clearClusterReadCaches(clusterId);
  };
  if (handleSecretRequest(request, response, pathname, services.configStore, services.auditStore, services.kubectlRunner, options.log, invalidateMutation)) {
    return;
  }

  if (handleResourceActionRequest(request, response, pathname, services.configStore, services.auditStore, services.kubectlRunner, options.log, invalidateMutation)) {
    return;
  }

  if (handleBulkResourceActionRequest(request, response, pathname, services.configStore, services.auditStore, services.kubectlRunner, options.log, invalidateMutation)) {
    return;
  }

  if (handleYamlRequest(request, response, pathname, services.configStore, services.auditStore, services.kubectlRunner, options.log, invalidateMutation)) {
    return;
  }

  if (handleDeploymentLogsRequest(request, response, pathname, services.configStore, services.kubectlRunner, options.log)) {
    return;
  }

  if (
    handleResourceDiscoveryEventsRequest(
      request,
      response,
      pathname,
      services.configStore,
      services.kubectlRunner,
      options.log,
      helper && directEnabled()
        ? (clusterId, signal) => {
            if (!services.configStore.load().settings.directApi) throw new Error("Go discovery requires the Go helper and direct Kubernetes API reads");
            return helper.discoverResources(clusterId, signal);
          }
        : undefined,
      helper && directEnabled()
        ? (target, signal) => {
            if (!services.configStore.load().settings.directApi) throw new Error("Go resource details require the Go helper and direct Kubernetes API reads");
            return helper.objectDetails("events", target, signal);
          }
        : undefined,
    )
  ) {
    return;
  }

  if (
    handleResourceDetailsRequest(
      request,
      response,
      pathname,
      services.configStore,
      services.kubectlRunner,
      services.usageHistory,
      options.log,
      helper && directEnabled()
        ? (target, signal) => {
            if (!services.configStore.load().settings.directApi) throw new Error("Go resource details require the Go helper and direct Kubernetes API reads");
            return helper.objectDetails("endpoints", target, signal);
          }
        : undefined,
      helper
        ? (operation, target, command, signal) => {
            if (operation === "yaml" && command.directApi) return helper.objectYaml(target, signal);
            return helper.kubectlDetail(operation, target, command, signal);
          }
        : undefined,
      helper,
    )
  ) {
    return;
  }

  writeError(response, 404, "ROUTE_NOT_FOUND", "Route is not implemented by KubeDeck");
}

function handleUpgrade(
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  options: GatewayOptions,
  watchWebSocket: ResourceWatchWebSocketServer,
  terminalWebSocket: PodTerminalWebSocketServer,
  sshWebSocket: NodeSshWebSocketServer,
  logsWebSocket: PodLogsWebSocketServer,
  isConnected: (clusterId: string) => boolean,
): void {
  const origin = requestOrigin(request);

  if (!isAllowedOrigin(origin)) {
    writePolicyViolation(request, socket, "Origin not allowed");
    return;
  }

  if (!isAuthorized(websocketToken(request), options.sessionToken)) {
    writePolicyViolation(request, socket, "Unauthorized");
    return;
  }

  // Node SSH is deliberately outside this check. It reaches the node over its
  // own credentials rather than through the kubeconfig, so "connected" says
  // nothing about whether it can work - and in practice it is unreachable
  // anyway, because the node list that leads to it is gated. Sessions already
  // open are still closed when the cluster is disconnected.
  const upgradePath = requestPath(request);
  const guardedCluster = upgradePath.endsWith("/ssh") ? null : clusterRouteRequiringConnection(upgradePath);
  if (guardedCluster !== null && !isConnected(guardedCluster)) {
    writePolicyViolation(request, socket, "Cluster is disconnected");
    return;
  }

  if (sshWebSocket.handleUpgrade(request, socket, head)) return;
  if (terminalWebSocket.handleUpgrade(request, socket, head)) return;
  if (logsWebSocket.handleUpgrade(request, socket, head)) return;
  if (watchWebSocket.handleUpgrade(request, socket, head)) return;
  writePolicyViolation(request, socket, "Unknown WebSocket route");
}

export async function startGateway(options: GatewayOptions): Promise<GatewayHandle> {
  if (options.clusterBackend === "go" && !options.clusterHelperPath) throw new Error("Missing Go cluster runtime path");
  const resourceCache = new ResourceSnapshotCache();
  const watchEvents = new ResourceWatchEventHub();
  const directApi = options.directApi && options.clusterBackend !== "go" ? new DirectApiTransport(options.log) : null;
  const clusterHelper = options.clusterHelperPath
    ? new ClusterHelper(options.clusterHelperPath, options.spawnClusterHelper, (id) => configStore.listClusters().find((item) => item.id === id)?.kubeconfigPath)
    : null;
  const helper = options.clusterBackend === "go" ? (clusterHelper ?? undefined) : undefined;
  const watchSource: ApiWatchSource | null = helper
    ? {
        informerFor: (command, resource, namespace, callbacks) =>
          command.directApi ? helper.startObjectWatch(command.clusterId, resource, namespace, callbacks) : helper.cliWatch(command, callbacks),
      }
    : directApi;
  const watchManager = new WatchManager(options.log, resourceCache, watchEvents, options.spawnKubectl, undefined, undefined, watchSource);
  const watchWebSocket = new ResourceWatchWebSocketServer(watchEvents, options.log);
  const configStore = new ConfigStore(options.appDataRoot);
  const auditStore = new AuditStore(options.appDataRoot, options.log);
  const connections = new ClusterConnectionRegistry();
  const kubectlRunner = new KubectlRunner(
    options.log,
    options.spawnKubectl,
    directApi,
    helper ? goMetricsReader(helper) : undefined,
    helper,
    helper ? watchManager.tableSource.bind(watchManager) : undefined,
    helper ? undefined : (id) => connections.profileChanged(id),
  );
  const portForwardManager = new PortForwardManager(options.log, {
    verify: (clusterId, input) => verifyLiveUid(configStore, kubectlRunner, { ...input, clusterId }, AbortSignal.timeout(15000)),
    helper,
    spawnProcess: options.spawnKubectl,
  });
  const terminalWebSocket = new PodTerminalWebSocketServer(configStore, auditStore, kubectlRunner, options.log, {
    helper,
    ptyFactory: options.terminalPtyFactory,
  });
  const sshHostKeys = new SshHostKeyStore(configStore.paths.knownHosts);
  const sshWebSocket = new NodeSshWebSocketServer(auditStore, sshHostKeys, options.log, {
    clientFactory: options.sshClientFactory,
    hostKeyDecisionTimeoutMs: options.sshHostKeyDecisionTimeoutMs,
  });
  const logsWebSocket = new PodLogsWebSocketServer(
    configStore,
    options.log,
    options.spawnKubectl ?? (spawn as SpawnProcess),
    helper
      ? async (target, signal) => {
          if (!configStore.load().settings.directApi) return helper.cliStream(clusterCommand(configStore, target.clusterId, podLogsArgs(target), 0, 0), signal);
          return helper.followPodLogs(target, signal);
        }
      : undefined,
    (target, signal) => verifyLiveUid(configStore, kubectlRunner, { ...target, name: target.pod, resource: "pods" }, signal),
  );
  const secretStore = options.secretStore ?? new MemorySecretStore();
  const usageHistory = new UsageHistorySampler(configStore, kubectlRunner, options.log);
  const services: GatewayServices = {
    clusterHelper,
    readNamespaces: helper
      ? (clusterId, signal) => {
          if (!configStore.load().settings.directApi) return kubectlRunner.runJson(clusterCommand(configStore, clusterId, ["get", "namespaces", "-o", "json"], 30, 64 * 1024 * 1024), signal);
          return helper.listNamespaces(clusterId, signal);
        }
      : undefined,
    configStore,
    auditStore,
    kubectlRunner,
    directApi,
    resourceCache,
    watchManager,
    usageHistory,
    portForwardManager,
    terminalWebSocket,
    logsWebSocket,
    sshWebSocket,
    sshHostKeys,
    secretStore,
    connections,
  };

  const sockets = new Set<Socket>();
  // A request target that the URL parser or decodeURIComponent rejects throws
  // synchronously, before any route has a chance to answer. Unguarded, that
  // throw lands in the main process as an uncaught exception.
  const server = http.createServer((request, response) => {
    try {
      handleRequest(request, response, options, services);
    } catch (error) {
      options.log(`gateway request rejected url=${JSON.stringify(request.url ?? "")} error=${error instanceof Error ? error.message : String(error)}`);
      if (!response.headersSent) writeError(response, 400, "INVALID_REQUEST", "Request target is not valid");
      else response.destroy();
    }
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  server.on("upgrade", (request, socket, head) => {
    try {
      handleUpgrade(
        request,
        socket,
        head,
        options,
        watchWebSocket,
        terminalWebSocket,
        sshWebSocket,
        logsWebSocket,
        (clusterId) => connections.isConnected(clusterId) && !connections.profileChanged(clusterId),
      );
    } catch (error) {
      options.log(`gateway upgrade rejected url=${JSON.stringify(request.url ?? "")} error=${error instanceof Error ? error.message : String(error)}`);
      socket.destroy();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Unable to determine Node Gateway address");
  }

  const baseUrl = `http://127.0.0.1:${address.port}`;
  options.log(`node gateway ready url=${baseUrl}`);

  let closing: Promise<void> | null = null;

  return {
    baseUrl,
    listGoNamespaces: clusterHelper ? (clusterId, signal) => clusterHelper.listNamespaces(clusterId, signal) : undefined,
    checkClusterHelper: clusterHelper ? (signal) => clusterHelper.health(signal) : undefined,
    streamClusterHelperProbe: clusterHelper ? (mode, signal) => clusterHelper.streamProbe(mode, signal) : undefined,
    close: () => {
      if (closing) return closing;

      closing = (async () => {
        services.usageHistory.close();
        services.logsWebSocket.close();
        await services.sshWebSocket.close();
        await services.terminalWebSocket.close();
        await services.portForwardManager.close();
        await services.watchManager.close();
        watchWebSocket.close();
        await services.kubectlRunner.close();
        services.directApi?.close();

        for (const socket of sockets) {
          socket.destroy();
        }

        await new Promise<void>((resolve) => {
          server.close(() => resolve());
        });

        await clusterHelper?.close();
        options.log("node gateway stopped");
      })();

      return closing;
    },
  };
}
