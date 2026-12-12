import { operationRegistry } from "../clusterClient/runtime";
import type { ServerResponse } from "node:http";
import type { ClusterHelperStatus } from "../clusterClient/helper";
import { writeJson } from "../http";
import { routeOwnershipSummary } from "../routeOwnership";
import type { GatewayOptions, MigrationStatus } from "../types";

export async function writeMigrationStatus(
  response: ServerResponse,
  options: GatewayOptions,
  nodeWatchCount = 0,
  nodeTerminalCount = 0,
  nodeSshCount = 0,
  nodePortForwardCount = 0,
  helper: ClusterHelperStatus = { state: "unconfigured" },
  directApi = true,
): Promise<void> {
  const routes = routeOwnershipSummary();
  const body: MigrationStatus = {
    mode: options.clusterBackend === "go" ? "mixed" : "node-only",
    clusterRuntime: {
      schemaVersion: 1,
      defaultExecutor: options.clusterBackend ?? "node",
      podLogsFollow: options.clusterBackend ?? "node",
      ...(options.clusterBackend === "go"
        ? ({
            operations: operationRegistry(directApi),
            portForwardPid: "helper",
            access: "go",
            terminal: "go",
            forward: "go",
            secrets: "go",
            writes: "go",
            podExec: "go",
            podLogsOnce: "go",
            deploymentLogs: "go",
            namespaces: "go",
            discovery: "go",
            resourceLists: "go",
            watches: "go",
            resourceEvents: "go",
            serviceEndpoints: "go",
            yamlDescribe: "go",
            metrics: "go",
            panels: ["overview", "problems", "search", "related"],
          } as const)
        : {}),
      helper,
    },
    gateway: {
      runtime: "node",
      version: options.appVersion,
      processId: process.pid,
      nodeVersion: process.versions.node,
    },
    legacyBackend: {
      enabled: false,
      healthy: false,
    },
    routes,
    processes: {
      watches: nodeWatchCount,
      terminals: nodeTerminalCount,
      portForwards: nodePortForwardCount,
      sshSessions: nodeSshCount,
      source: "node",
    },
  };

  writeJson(response, body);
}
