# KubeDeck 3.3.1

- Delete confirmations show selected resources and the exact flags without offering an unscoped shell command. The in-app API still targets the selected cluster.
- RollingUpdate DaemonSets stay in progress when the API omits an updated-node count of zero.
- Recurring Events are sorted by their most recent occurrence rather than their initial timestamp.

The Node Gateway still owns all 60 public routes. Kubernetes operations use the bundled Go process by default.
