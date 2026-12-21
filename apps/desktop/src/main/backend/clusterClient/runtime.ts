import type { GatewayOptions } from "../types";

// One immutable choice at startup. The explicit Node override is kept for
// rollback until installer parity is verified on each desktop target.
export function runtimeOptions(selection: string | undefined) {
  return { clusterBackend: selection === "node" ? "node" : "go" } satisfies Partial<GatewayOptions>;
}

export function operationRegistry(directApi: boolean) {
  const configured = directApi ? "client-go" : "kubectl";
  return [
    {
      operations: [
        "namespaces",
        "discovery",
        "lists",
        "watch",
        "overview",
        "problems",
        "search",
        "related",
        "events",
        "endpoints",
        "metrics",
        "logs",
        "follow",
        "deploymentLogs",
        "yaml",
        "cordon",
        "uncordon",
        "bulkCordon",
        "bulkUncordon",
      ],
      transport: configured,
      reason: "directApi",
      test: "cluster-helper.integration",
    },
    {
      operations: ["access", "exec", "terminal", "forward", "secretKeys", "secretReveal", "secretUpdate"],
      transport: "client-go",
      reason: "Kubernetes subresources and versioned writes",
      test: "cluster-helper.integration",
    },
    { operations: ["describe", "dry-run", "apply"], transport: "kubectl", reason: "CLI printers and version-checked updates", test: "yaml" },
    {
      operations: ["scale", "label", "restart", "redeploy", "trigger", "delete", "drain", "bulk"],
      transport: "kubectl",
      reason: "kubectl compatibility and partial output",
      test: "resource-actions",
    },
  ].map((row) => ({ ...row, executor: "go", requiresKubectl: row.transport === "kubectl" }));
}
