import { applyTableParts, type TableBase, type TablePart, tableKind } from "../shared/tableRows";
import type {
  ApiKeyUpdate,
  AppConfig,
  AuditResponse,
  BackendInfo,
  Cluster,
  ClusterKubeconfig,
  ClusterLiveSessions,
  ClusterOverviewResponse,
  CommandResult,
  DeploymentLogTargetsResponse,
  DisconnectClusterResult,
  ErrorInfo,
  GlobalSearchResponse,
  KnownSshHost,
  LlmAnalyzeResourceRequest,
  LlmAnalyzeResourceResponse,
  LlmPromptPreviewResponse,
  LlmStatus,
  LlmTestResponse,
  PodLogsStreamMessage,
  PodUsageResponse,
  PortForwardSession,
  PortForwardStartRequest,
  ProblemsResponse,
  RelatedResourcesResponse,
  ResourceCacheStatus,
  ResourceDefinition,
  ResourceEventsResponse,
  ResourceRow,
  ResourceWatchEvent,
  SecretKeysResponse,
  SecretRevealResponse,
  ServiceEndpointsResponse,
  Settings,
  UsageHistoryResponse,
  WatchSession,
  WatchStatus,
} from "./types";
import { hasResourceUid } from "./utils/kubeResources";

export class ApiError extends Error {
  info: ErrorInfo;

  constructor(info: ErrorInfo) {
    super(info.message);
    this.info = info;
  }
}

async function parseApiErrorResponse(response: Response): Promise<ErrorInfo> {
  let detail: ErrorInfo = { code: "HTTP_ERROR", message: response.statusText, rawStderr: "", commandPreview: "" };
  const text = await response.text();
  try {
    const body = JSON.parse(text);
    if (isErrorInfo(body.detail)) {
      detail = body.detail;
    } else if (typeof body.detail === "string") {
      detail.message = body.detail || response.statusText;
    }
  } catch {
    detail.message = text || response.statusText;
  }
  return detail;
}

function isErrorInfo(value: unknown): value is ErrorInfo {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.code === "string" && typeof candidate.message === "string" && typeof candidate.rawStderr === "string" && typeof candidate.commandPreview === "string";
}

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

type OperationConfirmation = {
  generation?: number;
  uid?: string;
  clusterId: string;
  action: string;
  typedName: string;
  namespace?: string;
  resource?: string;
  name?: string;
  commandPreviewHash?: string;
};

export class ApiClient {
  constructor(
    private baseUrl: string,
    private token: string,
  ) {}

  async request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        "X-KubeDeck-Token": this.token,
        ...(init?.headers ?? {}),
      },
    });
    if (!response.ok) {
      throw new ApiError(await parseApiErrorResponse(response));
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      return (await response.json()) as T;
    }
    return (await response.text()) as T;
  }

  health() {
    return this.request<{ ok: boolean }>("/health");
  }

  config() {
    return this.request<AppConfig>("/config");
  }

  appInfo(signal?: AbortSignal) {
    return this.request<BackendInfo>("/app/info", { signal });
  }

  updateSettings(settings: Settings, apiKeyUpdate?: ApiKeyUpdate) {
    return this.request<AppConfig>("/settings", { method: "PUT", body: JSON.stringify({ settings, apiKeyUpdate }) });
  }

  llmStatus() {
    return this.request<LlmStatus>("/llm/status");
  }

  testLlm(settings?: Settings["llm"], apiKeyUpdate?: ApiKeyUpdate) {
    return this.request<LlmTestResponse>("/llm/test", {
      method: "POST",
      body: JSON.stringify({ ...(settings ? { settings } : {}), apiKeyUpdate }),
    });
  }

  analyzeResourceWithLlm(request: LlmAnalyzeResourceRequest) {
    return this.request<LlmAnalyzeResourceResponse>("/llm/analyze-resource", { method: "POST", body: JSON.stringify(request) });
  }
  previewLlmResourcePrompt(request: LlmAnalyzeResourceRequest) {
    return this.request<LlmPromptPreviewResponse>("/llm/preview-resource-prompt", { method: "POST", body: JSON.stringify(request) });
  }

  kubectlStatus() {
    return this.request<{ ok: boolean; version: { gitVersion?: string }; commandPreview: string }>("/kubectl/status");
  }

  resourceCacheStatus() {
    return this.request<ResourceCacheStatus>("/resource-cache/status");
  }

  clearResourceCache(clusterId?: string) {
    const suffix = clusterId ? `?cluster_id=${encodeURIComponent(clusterId)}` : "";
    return this.request<{ cleared: number }>(`/resource-cache/clear${suffix}`, { method: "POST" });
  }

  watchStatus() {
    return this.request<WatchStatus>("/watches/status");
  }

  startWatch(clusterId: string, resource: string, namespace = "all") {
    return this.request<WatchSession & { alreadyRunning?: boolean }>(`/clusters/${clusterId}/watches`, {
      method: "POST",
      body: JSON.stringify({ resource, namespace }),
    });
  }

  stopWatch(id: string) {
    return this.request<{ ok: boolean; found: boolean; watch?: WatchSession }>(`/watches/${id}`, { method: "DELETE" });
  }

  stopAllWatches() {
    return this.request<{ ok: boolean; stopped: number; watches: WatchSession[] }>("/watches/stop-all", { method: "POST" });
  }

  importCluster(sourcePath: string, displayName?: string) {
    return this.request<Cluster>("/clusters/import", { method: "POST", body: JSON.stringify({ sourcePath, displayName }) });
  }

  renameCluster(id: string, displayName: string, railLabel?: string) {
    return this.request<Cluster>(`/clusters/${id}`, { method: "PATCH", body: JSON.stringify({ displayName, railLabel }) });
  }

  reorderClusters(clusterIds: string[]) {
    return this.request<{ clusters: Cluster[] }>("/clusters/order", { method: "PUT", body: JSON.stringify({ clusterIds }) });
  }

  removeCluster(id: string) {
    return this.request<{ ok: boolean }>(`/clusters/${id}`, { method: "DELETE" });
  }

  openCluster(id: string) {
    return this.request<{ cluster: Cluster; namespaces: Array<{ metadata: { name: string } }> }>(`/clusters/${id}/open`, { method: "POST" });
  }

  // Disconnect answers 409 with the sessions it would have closed, and the
  // generic error path drops that payload, so this one reads the body itself.
  // Check and teardown are the same request: nothing can start in between.
  async disconnectCluster(id: string, force = false): Promise<DisconnectClusterResult> {
    const response = await fetch(`${this.baseUrl}/clusters/${id}/disconnect${force ? "?force=true" : ""}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-KubeDeck-Token": this.token },
    });
    if (response.status === 409) {
      const body = (await response.json()) as { sessions?: ClusterLiveSessions };
      return { ok: false, sessions: body.sessions ?? { watches: 0, portForwards: 0, terminals: 0, sshSessions: 0 } };
    }
    if (!response.ok) throw new ApiError(await parseApiErrorResponse(response));
    const body = (await response.json()) as { stopped?: ClusterLiveSessions };
    return { ok: true, stopped: body.stopped ?? { watches: 0, portForwards: 0, terminals: 0, sshSessions: 0 } };
  }

  openLastCluster() {
    return this.request<{ cluster: Cluster | null; namespaces?: Array<{ metadata: { name: string } }> }>("/clusters/last/open", { method: "POST" });
  }

  namespaces(clusterId: string, signal?: AbortSignal) {
    return this.request<{ items: Array<{ metadata: { name: string } }> }>(`/clusters/${clusterId}/namespaces`, { signal });
  }

  async resources(
    clusterId: string,
    resource: string,
    namespace: string,
    signal?: AbortSignal,
    options: { useCache?: boolean; forceRefresh?: boolean; tableBase?: TableBase<ResourceRow> | null } = {},
  ) {
    const params = new URLSearchParams({ namespace: namespace === "=all" ? "all" : namespace });
    if (options.useCache) params.set("useCache", "true");
    if (options.forceRefresh) params.set("forceRefresh", "true");
    type List = { items: ResourceRow[]; rawCount: number; cached?: boolean; cacheTtlSeconds?: number; tableBase?: TableBase<ResourceRow> };
    const path = `/clusters/${clusterId}/resources/${resource}?${params.toString()}`;
    if (namespace === "=all") {
      const result = await this.request<List>(path, { signal });
      const items = result.items.filter((item) => item.namespace === "all");
      return { ...result, items, rawCount: items.length };
    }
    if (!tableKind(resource) || options.tableBase === undefined) return this.request<List>(path, { signal });
    const scope = JSON.stringify([clusterId, resource, namespace]);
    const base = options.tableBase?.scope === scope ? options.tableBase : null;
    const data = await this.request<List & { kind?: string; scope?: string; revision?: string; baseRevision?: string; parts?: TablePart<ResourceRow>[] }>(
      path + "&tableRows=1" + (base ? "&since=" + encodeURIComponent(base.revision) : ""),
      { signal },
    );
    if (!data.revision && !data.baseRevision && Array.isArray(data.items)) return data;
    const items = data.kind === "TableRowsV1" && base ? applyTableParts(base, data) : data.kind === "ResourceList" ? data.items : null;
    if (data.scope !== scope || !data.revision || !Array.isArray(items) || items.length !== data.rawCount) return this.request<List>(path, { signal });
    return { items, rawCount: data.rawCount, tableBase: { scope, revision: data.revision, items } };
  }

  resourceDefinitions(clusterId: string, signal?: AbortSignal) {
    return this.request<{ items: ResourceDefinition[] }>(`/clusters/${clusterId}/resource-definitions`, { signal });
  }

  problems(clusterId: string, signal?: AbortSignal) {
    return this.request<ProblemsResponse>(`/clusters/${clusterId}/problems`, { signal });
  }

  overview(clusterId: string, namespaces: string[], signal?: AbortSignal) {
    const namespace = namespaces.length ? namespaces.join(",") : "all";
    return this.request<ClusterOverviewResponse>(`/clusters/${clusterId}/overview?namespace=${encodeURIComponent(namespace)}`, { signal });
  }

  audit(limit = 200, signal?: AbortSignal) {
    return this.request<AuditResponse>(`/audit?limit=${encodeURIComponent(String(limit))}`, { signal });
  }

  knownSshHosts(signal?: AbortSignal) {
    return this.request<{ items: KnownSshHost[] }>("/ssh/known-hosts", { signal });
  }

  forgetKnownSshHost(host: string, port: number) {
    return this.request<{ removed: boolean }>("/ssh/known-hosts", { method: "DELETE", body: JSON.stringify({ host, port }) });
  }

  search(clusterId: string, query: string, namespace = "all", limit = 120, includeCrdInstances = true, signal?: AbortSignal) {
    const params = new URLSearchParams({
      q: query,
      namespace,
      limit: String(limit),
      includeCrdInstances: String(includeCrdInstances),
    });
    return this.request<GlobalSearchResponse>(`/clusters/${clusterId}/search?${params.toString()}`, { signal });
  }

  resourceText(clusterId: string, resource: string, namespace: string, name: string, view: "yaml" | "describe", signal?: AbortSignal, uid?: string) {
    const query = view === "describe" && hasResourceUid(uid) ? "?uid=" + encodeURIComponent(uid) : "";
    return this.request<string>(`/clusters/${clusterId}/resources/${encodeURIComponent(resource)}/${encodeURIComponent(namespace || "_cluster")}/${encodeURIComponent(name)}/${view}${query}`, {
      signal,
    });
  }

  resourceMetrics(clusterId: string, resource: string, namespace: string, name: string, signal?: AbortSignal, uid?: string) {
    return this.request<ResourceRow>(
      `/clusters/${clusterId}/resources/${encodeURIComponent(resource)}/${encodeURIComponent(namespace || "_cluster")}/${encodeURIComponent(name)}/metrics${uid ? "?uid=" + encodeURIComponent(uid) : ""}`,
      { signal },
    );
  }

  serviceEndpoints(clusterId: string, resource: string, namespace: string, name: string, signal?: AbortSignal, uid?: string) {
    const query = hasResourceUid(uid) ? "?uid=" + encodeURIComponent(uid) : "";
    return this.request<ServiceEndpointsResponse>(
      `/clusters/${clusterId}/resources/${encodeURIComponent(resource)}/${encodeURIComponent(namespace || "_cluster")}/${encodeURIComponent(name)}/endpoints${query}`,
      { signal },
    );
  }

  podUsage(clusterId: string, namespace: string, signal?: AbortSignal) {
    return this.request<PodUsageResponse>(`/clusters/${clusterId}/pod-usage?namespace=${encodeURIComponent(namespace)}`, { signal });
  }

  usageHistory(clusterId: string, resource: string, namespace: string, name: string, signal?: AbortSignal) {
    return this.request<UsageHistoryResponse>(
      `/clusters/${clusterId}/resources/${encodeURIComponent(resource)}/${encodeURIComponent(namespace || "_cluster")}/${encodeURIComponent(name)}/usage-history`,
      { signal },
    );
  }

  resourceEvents(clusterId: string, resource: string, namespace: string, name: string, signal?: AbortSignal) {
    return this.request<ResourceEventsResponse>(`/clusters/${clusterId}/resources/${encodeURIComponent(resource)}/${encodeURIComponent(namespace || "_cluster")}/${encodeURIComponent(name)}/events`, {
      signal,
    });
  }

  relatedResources(clusterId: string, resource: string, namespace: string, name: string, signal?: AbortSignal, uid?: string) {
    const query = hasResourceUid(uid) ? "?uid=" + encodeURIComponent(uid) : "";
    return this.request<RelatedResourcesResponse>(
      `/clusters/${clusterId}/resources/${encodeURIComponent(resource)}/${encodeURIComponent(namespace || "_cluster")}/${encodeURIComponent(name)}/related${query}`,
      { signal },
    );
  }

  secretKeys(clusterId: string, namespace: string, name: string, signal?: AbortSignal) {
    return this.request<SecretKeysResponse>(`/clusters/${clusterId}/secrets/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/keys`, { signal });
  }

  revealSecret(clusterId: string, namespace: string, name: string, key: string, expected: { uid: string; resourceVersion: string }) {
    return this.request<SecretRevealResponse>(`/clusters/${clusterId}/secrets/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/reveal`, {
      method: "POST",
      body: JSON.stringify({ key, uid: expected.uid, resourceVersion: expected.resourceVersion }),
    });
  }

  auditSecretCopy(clusterId: string, namespace: string, name: string, key: string) {
    return this.request<{ ok: boolean }>(`/clusters/${clusterId}/secrets/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/copy`, { method: "POST", body: JSON.stringify({ key }) });
  }

  // The value goes as base64, written to the Secret as it is.
  updateSecret(clusterId: string, namespace: string, name: string, key: string, encoded: string, expected: { uid: string; resourceVersion: string }) {
    return this.request<{ ok: boolean }>(`/clusters/${clusterId}/secrets/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/update`, {
      method: "POST",
      body: JSON.stringify({ key, encoded, uid: expected.uid, resourceVersion: expected.resourceVersion }),
    });
  }

  clusterKubeconfig(clusterId: string, signal?: AbortSignal) {
    return this.request<ClusterKubeconfig>(`/clusters/${clusterId}/kubeconfig`, { signal });
  }

  saveClusterKubeconfig(clusterId: string, content: string, typedName: string, revision: string, identity?: { displayName: string; railLabel: string }) {
    return this.request<{ ok: boolean; cluster: Cluster; path: string; cleanupFailed?: boolean }>(`/clusters/${clusterId}/kubeconfig`, {
      method: "PUT",
      body: JSON.stringify({ content, revision, identity, confirmation: { clusterId, action: "kubeconfig.update", typedName } }),
    });
  }

  dryRunYaml(clusterId: string, yaml: string, signal?: AbortSignal) {
    return this.request<string>(`/clusters/${clusterId}/yaml/dry-run`, { method: "POST", signal, body: JSON.stringify({ yaml }) });
  }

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
    return this.request<string>(`/clusters/${clusterId}/yaml/apply`, { method: "PUT", body: JSON.stringify({ yaml, confirmation }) });
  }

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
    return this.request<string>(`/clusters/${clusterId}/resources/${encodeURIComponent(resource)}/${encodeURIComponent(namespace || "_cluster")}/${encodeURIComponent(name)}/action`, {
      method: "POST",
      body: JSON.stringify({ action, replicas, jobName, labels, confirmation }),
    });
  }

  // One request for many objects of one kind; every object comes back with its
  // own result, so one refusal does not hide what happened to the rest.
  bulkResourceAction(clusterId: string, resource: string, action: string, targets: BulkActionTarget[]) {
    const confirmation = {
      clusterId,
      action,
      resource: resource.toLowerCase(),
      targets: targets.map(({ namespace, name, uid }) => ({ uid, namespace: namespace || "_cluster", name })),
    };
    return this.request<{ results: BulkActionResult[] }>(`/clusters/${clusterId}/resources/${encodeURIComponent(resource)}/bulk-action`, {
      method: "POST",
      body: JSON.stringify({ action, targets: targets.map((target) => ({ ...target, namespace: target.namespace || "_cluster" })), confirmation }),
    });
  }

  podText(clusterId: string, namespace: string, name: string, view: "yaml" | "describe" | "logs", tail = 500, follow = false, signal?: AbortSignal) {
    const suffix = view === "logs" ? `?tail=${tail}&follow=${follow}` : "";
    return this.request<string>(`/clusters/${clusterId}/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/${view}${suffix}`, { signal });
  }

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
    return this.request<string>(`/clusters/${clusterId}/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/logs?${params.toString()}`, { signal });
  }

  deploymentLogTargets(clusterId: string, namespace: string, name: string, signal?: AbortSignal, uid?: string) {
    return this.request<DeploymentLogTargetsResponse>(
      `/clusters/${clusterId}/deployments/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/log-targets${uid ? "?uid=" + encodeURIComponent(uid) : ""}`,
      { signal },
    );
  }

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
    return this.request<string>(`/clusters/${clusterId}/deployments/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/logs?${params.toString()}`, { signal });
  }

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
    return this.request<CommandResult>(`/clusters/${clusterId}/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/exec`, {
      method: "POST",
      body: JSON.stringify({ command, container, shell, confirmation }),
    });
  }

  resourceWatchEventsUrl(clusterId: string, resource: string, namespace = "all") {
    const url = new URL(this.baseUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = `/clusters/${clusterId}/resources/${encodeURIComponent(resource)}/watch-events`;
    url.searchParams.set("namespace", namespace || "all");
    url.searchParams.set("token", this.token);
    return url.toString();
  }

  // Following a pod is a stream, not a poll: one `kubectl logs -f` behind a
  // socket instead of a full tail re-fetched every three seconds.
  podLogsStreamUrl(clusterId: string, namespace: string, name: string, options: { uid?: string; container?: string; tail?: number; timestamps?: boolean; previous?: boolean } = {}) {
    const url = new URL(this.baseUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = `/clusters/${clusterId}/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/logs/stream`;
    if (options.uid) url.searchParams.set("uid", options.uid);
    if (options.container) url.searchParams.set("container", options.container);
    if (options.tail) url.searchParams.set("tail", String(options.tail));
    if (options.timestamps) url.searchParams.set("timestamps", "true");
    if (options.previous) url.searchParams.set("previous", "true");
    url.searchParams.set("token", this.token);
    return url.toString();
  }

  parsePodLogsStreamMessage(raw: string): PodLogsStreamMessage | null {
    try {
      const parsed = JSON.parse(raw) as PodLogsStreamMessage;
      return parsed && typeof parsed === "object" && typeof parsed.type === "string" ? parsed : null;
    } catch {
      return null;
    }
  }

  parseResourceWatchEvent(raw: string): ResourceWatchEvent | null {
    try {
      const parsed = JSON.parse(raw) as ResourceWatchEvent;
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }

  nodeSshUrl(clusterId: string, name: string) {
    const url = new URL(this.baseUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = `/clusters/${clusterId}/nodes/${encodeURIComponent(name)}/ssh`;
    url.searchParams.set("token", this.token);
    return url.toString();
  }

  podTerminalUrl(clusterId: string, namespace: string, name: string, container?: string, shell = "auto", size?: { cols: number; rows: number }, uid?: string) {
    const url = new URL(this.baseUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = `/clusters/${clusterId}/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/terminal`;
    url.searchParams.set("token", this.token);
    if (container) url.searchParams.set("container", container);
    if (uid) url.searchParams.set("uid", uid);
    if (shell) url.searchParams.set("shell", shell);
    if (size && Number.isFinite(size.cols) && Number.isFinite(size.rows) && size.cols > 0 && size.rows > 0) {
      url.searchParams.set("cols", String(Math.trunc(size.cols)));
      url.searchParams.set("rows", String(Math.trunc(size.rows)));
    }
    return url.toString();
  }

  portForwards(signal?: AbortSignal) {
    return this.request<{ items: PortForwardSession[] }>("/port-forwards", { signal });
  }

  startPortForward(clusterId: string, request: PortForwardStartRequest) {
    return this.request<PortForwardSession>(`/clusters/${clusterId}/port-forwards`, { method: "POST", body: JSON.stringify(request) });
  }

  stopPortForward(id: string) {
    return this.request<{ ok: boolean }>(`/port-forwards/${id}`, { method: "DELETE" });
  }
}
