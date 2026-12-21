import type { ErrorInfo, SshSettings } from "@kubedeck/shared-types";

export type { ApiKeyUpdate, AppConfig, Cluster, ErrorInfo, Language, LlmSettings, Settings, SshAuthMethod, SshSettings, Theme } from "@kubedeck/shared-types";
export type AppFolder = "root" | "logs" | "config" | "kubeconfigs";
export type { ReleaseNote, UpdateState, UpdateStatus } from "../shared/updateState";

export interface LlmStatus {
  enabled: boolean;
  configured: boolean;
  provider: "openai_compatible";
  baseUrl: string;
  model: string;
  secretStorageAvailable: boolean;
}

export interface LlmTestResponse {
  ok: boolean;
  message: string;
  code?: string;
  model?: string;
  elapsedMs?: number;
  status: LlmStatus;
}

export interface LlmAnalyzeResourceRequest {
  clusterId: string;
  resource: string;
  kind?: string;
  namespace?: string;
  name: string;
  resourceObject: Record<string, unknown>;
  yaml?: string;
  events?: ResourceRow[];
  describe?: string;
  relatedResources?: RelatedLink[];
  usageHistory?: UsageHistoryResponse | null;
  userRequest?: string;
}

export interface LlmAnalyzeResourceResponse {
  answer: string;
  model: string;
  elapsedMs: number;
  contextChars: number;
  truncated: boolean;
  maxOutputTokens: number;
}
export interface LlmPromptPreviewResponse {
  messages: Array<{ role: string; content: string }>;
  context: string;
  contextChars: number;
  truncated: boolean;
  maxOutputTokens: number;
}

export interface DesktopInfo {
  appName: string;
  appVersion: string;
  electronVersion: string;
  chromeVersion: string;
  nodeVersion: string;
  platform: string;
  arch: string;
  isPackaged: boolean;
  paths: Record<AppFolder, string>;
}

export interface BackendInfo {
  service: string;
  backendVersion: string;
  pythonVersion: string;
  platform: string;
  processId: number;
  paths: Record<AppFolder, string>;
  settings: {
    kubectlPath: string;
    refreshIntervalSeconds: number;
    logsTailLines: number;
    language: string;
    theme: string;
    llm?: LlmStatus;
    ssh?: SshSettings;
  };
  clusters: number;
}

export interface ResourceRow {
  uid: string;
  name: string;
  namespace?: string;
  createdAt?: string;
  [key: string]: unknown;
}

export interface GlobalSearchItem extends ResourceRow {
  resource: string;
  kind: string;
  namespace?: string;
  score: number;
  matchedFields: string[];
  source: "global-search";
  title?: string;
  subtitle?: string;
  crdInstance?: boolean;
}

export interface GlobalSearchSummary {
  query: string;
  total: number;
  sources: Record<string, number>;
  errors: number;
  limited: boolean;
  generatedAt: string;
}

export interface GlobalSearchResponse {
  items: GlobalSearchItem[];
  summary: GlobalSearchSummary;
  errors: Array<ErrorInfo & { resource?: string; namespace?: string }>;
}

export interface ProblemsSummary {
  total: number;
  critical: number;
  warning: number;
  info: number;
  errors: number;
  generatedAt: string;
  sources: Record<string, number>;
  categories?: Record<string, number>;
  kinds?: Record<string, number>;
}

export interface ProblemsResponse {
  items: ResourceRow[];
  summary: ProblemsSummary;
  errors: Array<ErrorInfo & { resource?: string; namespace?: string }>;
}

export interface ClusterKubeconfig {
  revision: string;
  clusterId: string;
  displayName: string;
  path: string;
  editable: boolean;
  maxBytes: number;
  content: string;
}

export interface ClusterOverviewResponse {
  generatedAt: string;
  scope: { clusterId: string; namespaces: string[] };
  verdict: {
    tone: "success" | "pending" | "danger" | "neutral";
    reasonCodes: string[];
  };
  summary: {
    nodesReady: number;
    nodesTotal: number;
    workloadsHealthy: number;
    workloadsTotal: number;
    podsReady: number;
    podsTotal: number;
    critical: number;
    warning: number;
  };
  capacity: {
    workerNodes: number;
    totalNodes: number;
    excluded: {
      controlPlane: number;
      etcd: number;
      ingress: number;
    };
    views: Array<{
      key: string;
      label: string;
      groups: Array<{
        id: string;
        name: string;
        nodes: number;
        readyNodes: number;
        pressuredNodes: number;
        cpu: {
          used?: number;
          available?: number;
          allocatable?: number;
          measuredNodes: number;
        };
        memory: {
          used?: number;
          available?: number;
          allocatable?: number;
          measuredNodes: number;
        };
        storage: {
          used?: number;
          available?: number;
          allocatable?: number;
          measuredNodes: number;
        };
      }>;
    }>;
  };
  clusterProfile: {
    namespaces: number;
    schedulingDisabled: number;
    kubernetesVersions: string[];
    operatingSystems: string[];
    architectures: string[];
    containerRuntimes: string[];
  };
  workloads: Array<{
    resource: string;
    healthy: number;
    pending: number;
    danger: number;
    total: number;
  }>;
  sources: Record<string, number>;
  errors: Array<ErrorInfo & { resource?: string; namespace?: string }>;
}

export interface AuditEvent {
  timestamp: string;
  action: string;
  status: string;
  clusterId?: string;
  namespace?: string;
  resource?: string;
  name?: string;
  commandPreview?: string;
  message?: string;
  extra?: Record<string, unknown>;
}

export interface KnownSshHost {
  host: string;
  port: number;
  algorithm: string;
  fingerprint: string;
  rememberedAt: string;
}

export interface AuditResponse {
  items: AuditEvent[];
  limit: number;
}

export interface RelatedLink {
  uid?: string;
  key: string;
  resource: string;
  namespace: string;
  name: string;
  kind: string;
  relation: string;
  detail?: string;
}

export interface RelatedResourcesResponse {
  items: RelatedLink[];
  omittedCount: number;
  sources: Record<string, number>;
  errors: Array<ErrorInfo & { resource?: string; namespace?: string }>;
}

export interface DeploymentLogPodTarget {
  name: string;
  phase: string;
  containers: string[];
}

export interface DeploymentLogTargetsResponse {
  namespace: string;
  name: string;
  pods: DeploymentLogPodTarget[];
  containers: string[];
}

export interface ResourceEventsResponse {
  targetUid?: string;
  items: ResourceRow[];
  rawCount: number;
}

export interface ServiceEndpointEntry {
  address: string;
  ports: string;
  target: string;
  node: string;
  zone: string;
  ready: boolean;
}

export interface ServiceEndpointsResponse {
  items: ServiceEndpointEntry[];
  ready: number;
  notReady: number;
  total: number;
  truncated: boolean;
}

export interface PodUsageEntry {
  uid?: string;
  namespace: string;
  pod: string;
  cpu: string;
  memory: string;
  cpuMillicores: number | null;
  memoryBytes: number | null;
}

export interface PodUsageResponse {
  items: PodUsageEntry[];
}

export interface UsageStat {
  avg: number | null;
  p50: number | null;
  p95: number | null;
  max: number | null;
}

export interface UsageAggregate {
  samples: number;
  buckets: number;
  windowStart: number;
  windowEnd: number;
  firstSampleAt: number | null;
  lastSampleAt: number | null;
  coverage: number;
  cpu: UsageStat;
  memory: UsageStat;
}

export interface UsageHistoryPoint {
  start: number;
  cpuAvg: number | null;
  cpuMax: number | null;
  memoryAvg: number | null;
  memoryMax: number | null;
  samples: number;
}

export interface UsageHistoryResponse {
  uid?: string;
  pod: UsageAggregate | null;
  workload: UsageAggregate | null;
  workloadKey: string;
  workloadExact: boolean;
  workloadPods: number;
  points: UsageHistoryPoint[];
  bucketMs: number;
  retentionMs: number;
  // The last hour on the 15-second grid metrics-server publishes on. Drawing
  // only - every aggregate above is computed from `points`.
  finePoints: UsageHistoryPoint[];
  fineBucketMs: number;
  fineRetentionMs: number;
}

export interface SecretKeyInfo {
  key: string;
  encodedBytes: number;
  decodedBytes: number;
  validBase64: boolean;
  binary: boolean;
  // The bytes are valid UTF-8 and come back unchanged from it: safe to edit as text.
  utf8: boolean;
  // The value as the manifest holds it; null when it is too large to show.
  encoded: string | null;
}

export interface SecretKeysResponse {
  uid: string;
  resourceVersion: string;
  type: string;
  immutable: boolean;
  namespace: string;
  name: string;
  keys: SecretKeyInfo[];
}

export interface SecretRevealResponse {
  key: string;
  value: string;
  decodedBytes: number;
  binary: boolean;
}

export interface ResourceDefinition {
  name: string;
  shortNames: string;
  apiGroup: string;
  namespaced: boolean;
  kind: string;
  verbs: string;
}

export interface PortForwardSession {
  uid?: string;
  id: string;
  clusterId: string;
  namespace: string;
  resource: string;
  name: string;
  localPort: number;
  remotePort: number;
  status: string;
  pid: number;
  startedAt: string;
  commandPreview: string;
  url: string;
  source?: "kubedeck" | "external";
  stoppable?: boolean;
}

export interface PortForwardStartRequest {
  uid?: string;
  namespace: string;
  resource: string;
  name: string;
  /** 0 means backend should auto-pick a free local port. */
  localPort: number;
  remotePort: number;
}

export interface CommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  commandPreview: string;
  returnCode: number | null;
}

export type Section =
  | "overview"
  | "nodes"
  | "problems"
  | "namespaces"
  | "rbac"
  | "workloads"
  | "network"
  | "storage"
  | "config"
  | "crd"
  | "events"
  | "audit"
  | "about"
  | "port-forwards"
  | "help"
  | "settings";

// Leaving what is on screen can lose an edit. The guard runs `proceed` at once
// when nothing would be lost, and returns what it returned; otherwise it asks
// in a dialog, returns undefined, and runs `proceed` only once the person agrees.
export type NavigationGuard = <T>(proceed: () => T, nextSection?: Section) => T | undefined;

export interface ResourceCacheEntry {
  clusterId: string;
  resource: string;
  namespace: string;
  items?: number;
  rawCount?: number;
  ageSeconds: number;
  ttlSeconds: number;
  hits: number;
}

export interface ResourceCacheStatus {
  tables?: import("../shared/tableDiagnostics").TableStats[];
  enabled: boolean;
  mode: string;
  entries: number;
  items: ResourceCacheEntry[];
  resourcePollingEnabled?: boolean;
  discoveryCacheEnabled?: boolean;
  resourceListCacheEnabled?: boolean;
  resourceListTtlSeconds?: number;
  note?: string;
}

export interface WatchSession {
  subscribers?: number;
  snapshot?: import("../shared/tableDiagnostics").SnapshotStats;
  id: string;
  clusterId: string;
  resource: string;
  namespace: string;
  status: "running" | "stopping" | "stopped" | "failed" | string;
  pid?: number | null;
  startedAt: number;
  updatedAt: number;
  ageSeconds: number;
  stdoutLines: number;
  stderrLines: number;
  cacheEvents?: number;
  cacheInvalidations?: number;
  exitCode?: number | null;
  stoppedByUser: boolean;
  commandPreview: string;
  outputTail: string[];
  errorTail: string[];
  alreadyRunning?: boolean;
}

// What the pod logs stream sends: batches of lines, the odd error line from
// kubectl, and the end of the stream when the pod or container goes away.
export interface PodLogsStreamMessage {
  type: "status" | "lines" | "error" | "ended" | "heartbeat" | "pong" | string;
  lines?: string[];
  dropped?: number;
  message?: string;
  exitCode?: number | null;
  data?: string;
  clusterId?: string;
  namespace?: string;
  pod?: string;
  container?: string;
  commandPreview?: string;
  at?: number;
}

export interface ResourceWatchEvent {
  type: "resource.changed" | "watch.ended" | "status" | string;
  data?: string;
  clusterId?: string;
  watchId?: string;
  resource?: string;
  namespace?: string;
  name?: string;
  eventType?: string;
  cacheInvalidations?: number;
  at?: number;
}

export interface WatchStatus {
  enabled: boolean;
  mode: string;
  running: number;
  total: number;
  watches: WatchSession[];
  note?: string;
}

export interface ClusterLiveSessions {
  watches: number;
  portForwards: number;
  terminals: number;
  sshSessions: number;
}

// Disconnect either succeeds and reports what it closed, or refuses and reports
// what it would have closed. The caller confirms and retries with force.
export type DisconnectClusterResult = { ok: true; stopped: ClusterLiveSessions } | { ok: false; sessions: ClusterLiveSessions };
