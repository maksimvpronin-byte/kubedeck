import type { SpawnProcess } from "./kubectl/runner";
import type { TerminalPtyFactory } from "./terminal/podTerminalWebSocket";
import type { SshClientFactory } from "./ssh/nodeSshWebSocket";
import type { SecretStore } from "./security/secretStore";
import type { ClusterHelperSpawn, ClusterHelperStatus, StreamProbeMode } from "./clusterClient/helper";

export type RouteOwner = "node" | "python";
export type RouteTransport = "http" | "websocket";

export interface RouteOwnership {
  method: string;
  path: string;
  transport: RouteTransport;
  owner: RouteOwner;
  targetRelease: string;
  migratedIn?: string;
  sourceModule: string;
  notes?: string;
}

export interface MigrationStatus {
  mode: "node-only" | "mixed";
  clusterRuntime: {
    schemaVersion: 1;
    defaultExecutor: "node" | "go";
    operations?: ReturnType<typeof import("./clusterClient/runtime").operationRegistry>;
    portForwardPid?: "helper";
    access?: "go";
    terminal?: "go";
    forward?: "go";
    secrets?: "go";
    writes?: "go";
    podExec?: "go";
    podLogsOnce?: "go";
    deploymentLogs?: "go";
    podLogsFollow: "node" | "go";
    namespaces?: "go";
    discovery?: "go";
    resourceLists?: "go";
    watches?: "go";
    resourceEvents?: "go";
    serviceEndpoints?: "go";
    yamlDescribe?: "go";
    metrics?: "go";
    panels?: readonly import("./clusterClient/panels").Panel[];
    helper: ClusterHelperStatus;
  };
  gateway: {
    runtime: "node";
    version: string;
    processId: number;
    nodeVersion: string;
  };
  legacyBackend: {
    enabled: false;
    healthy: false;
  };
  routes: {
    totalExisting: number;
    nodeOwned: number;
    pythonOwned: number;
    node: Array<{
      method: string;
      path: string;
      transport: RouteTransport;
      migratedIn?: string;
    }>;
    python: Array<{
      method: string;
      path: string;
      transport: RouteTransport;
      targetRelease: string;
    }>;
  };
  processes: {
    watches: number;
    terminals: number;
    portForwards: number;
    sshSessions: number;
    source: "node";
  };
}

export interface GatewayOptions {
  sessionToken: string;
  appDataRoot: string;
  appVersion: string;
  log: (message: string) => void;
  clusterHelperPath?: string;
  clusterBackend?: "go" | "node";
  spawnClusterHelper?: ClusterHelperSpawn;
  spawnKubectl?: SpawnProcess;
  terminalPtyFactory?: TerminalPtyFactory | null;
  sshClientFactory?: SshClientFactory;
  sshHostKeyDecisionTimeoutMs?: number;
  secretStore?: SecretStore;
  // Answer raw GETs with KubeDeck's own API client (the application turns this
  // on; tests that drive a fake kubectl leave it off).
  directApi?: boolean;
}

export interface GatewayHandle {
  baseUrl: string;
  listGoNamespaces?: (clusterId: string, signal?: AbortSignal) => Promise<unknown>;
  checkClusterHelper?: (signal?: AbortSignal) => Promise<void>;
  streamClusterHelperProbe?: (mode: StreamProbeMode, signal?: AbortSignal) => AsyncIterable<Buffer>;
  close: () => Promise<void>;
}
