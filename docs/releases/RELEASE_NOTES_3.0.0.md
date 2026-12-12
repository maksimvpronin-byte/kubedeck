# KubeDeck 3.0.0

KubeDeck 3 moves Kubernetes operations to a bundled Go process. Electron still hosts the Node Gateway, which handles the 60 public routes, confirmation prompts and audit records. You do not need to install Go to run the app.

## What changes

- Direct reads, watches and streaming logs use Kubernetes client-go. Disconnecting a cluster or replacing its kubeconfig cancels requests for the old connection.
- Pod exec, interactive terminals, port forwarding and Secret operations use the Kubernetes API even when direct reads are disabled.
- Bulk actions report each target separately. If a write loses its response, check the resource before retrying. KubeDeck does not automatically replay the write through another backend.

## Upgrading from 2.x

Keep your existing settings and imported kubeconfigs. Keep system `kubectl` available on PATH or set its path in Settings. KubeDeck uses it for YAML, describe, resource actions and reads when direct API access is disabled.

For diagnostics, start the app with `KUBEDECK_CLUSTER_BACKEND=node` to select the previous runtime. Restart without the variable to return to Go.

[Regression checklist](https://github.com/maksimvpronin-byte/kubedeck/blob/v3.0.0/docs/releases/REGRESSION_CHECKLIST_3.0.0.md)
