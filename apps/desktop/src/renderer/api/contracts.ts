import type { ApiClient } from "../api";

// Shared by consumers and the containers that pass their API through.
export type ResourceListApi = Pick<ApiClient, "resources">;
export type ResourceTextApi = Pick<ApiClient, "resourceText">;
export type PodLogsApi = Pick<ApiClient, "deploymentLogTargets" | "deploymentLogs" | "parsePodLogsStreamMessage" | "podLogs" | "podLogsStreamUrl">;
export type NodeSshApi = Pick<ApiClient, "nodeSshUrl">;
export type PodTerminalApi = Pick<ApiClient, "podTerminalUrl">;
export type TerminalApi = NodeSshApi & PodTerminalApi;

export type ResourceDetailsApi = ResourceTextApi & Pick<ApiClient, "relatedResources" | "resourceEvents" | "resourceMetrics" | "serviceEndpoints" | "usageHistory">;
export type YamlActionsApi = ResourceTextApi & Pick<ApiClient, "applyYaml" | "dryRunYaml">;
export type LlmTabApi = ResourceTextApi & Pick<ApiClient, "analyzeResourceWithLlm" | "previewLlmResourcePrompt" | "relatedResources" | "resourceEvents">;
export type SecretApi = Pick<ApiClient, "auditSecretCopy" | "revealSecret" | "secretKeys" | "updateSecret">;
export type DrawerTabsApi = LlmTabApi & SecretApi & ResourceTextApi;
export type PodDrawerApi = DrawerTabsApi & ResourceDetailsApi & YamlActionsApi & Pick<ApiClient, "resourceAction" | "startPortForward">;

export type KnownHostsApi = Pick<ApiClient, "forgetKnownSshHost" | "knownSshHosts">;
export type CacheDiagnosticsApi = Pick<ApiClient, "clearResourceCache" | "resourceCacheStatus" | "watchStatus">;
export type WatchDiagnosticsApi = Pick<ApiClient, "startWatch" | "stopAllWatches" | "stopWatch" | "watchStatus">;
export type KubeconfigApi = Pick<ApiClient, "clusterKubeconfig" | "saveClusterKubeconfig">;
export type AuditApi = Pick<ApiClient, "audit">;
export type SettingsPanelApi = KnownHostsApi & CacheDiagnosticsApi & WatchDiagnosticsApi & KubeconfigApi & AuditApi & Pick<ApiClient, "llmStatus" | "testLlm">;

export type AboutApi = Pick<ApiClient, "appInfo">;
export type OverviewApi = Pick<ApiClient, "overview">;
export type ProblemsApi = Pick<ApiClient, "problems">;
export type PortForwardsApi = ResourceTextApi & Pick<ApiClient, "portForwards" | "startPortForward" | "stopPortForward">;
export type SectionRouterApi = AboutApi & OverviewApi & SettingsPanelApi & ProblemsApi & PortForwardsApi;
