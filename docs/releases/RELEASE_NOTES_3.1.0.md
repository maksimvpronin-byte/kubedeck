# KubeDeck 3.1.0

Live tables now transfer only the changes for Pods, Deployments, Services and Nodes when a synchronized watch is available. The first load still reads the complete list. After a connection gap or an expired revision, KubeDeck reloads the table automatically.

- Unchanged rows keep their selection. Recreating an object under the same name clears the old selection.
- Overview and Problems reuse the active Pod watch. Global search sends smaller Pod records from Go to the desktop.
- Closing unused tables releases idle watches after five to six minutes. Disconnecting a cluster cancels pending table loads.

In a local test with 300 simulated Pods, a single status change reduced the table response from about 305 KB to 1.3 KB. Actual results depend on the cluster, metrics and rate of change.

## Compatibility

The Node Gateway in Electron still serves all 60 public routes. The bundled Go process handles Kubernetes operations. No separate Go installation is required.

## Upgrading

Keep your existing settings and imported kubeconfigs. Keep system `kubectl` available for YAML, describe, resource actions and CLI reads.

[Measurements and limitations](https://github.com/maksimvpronin-byte/kubedeck/blob/v3.1.0/docs/go-runtime-performance-plan.md) · [Regression checklist](https://github.com/maksimvpronin-byte/kubedeck/blob/v3.1.0/docs/releases/REGRESSION_CHECKLIST_3.1.0.md)
