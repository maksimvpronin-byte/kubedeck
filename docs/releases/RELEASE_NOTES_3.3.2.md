# KubeDeck 3.3.2

- Single-resource delete and Pod restart confirmations identify the cluster, namespace and resource without offering a shell command.
- The Events feed, resource details and LLM diagnostics use the most recent occurrence of an event series.
- Overview shows DaemonSet rollouts in progress even when every previous-revision Pod is ready. OnDelete DaemonSets are not treated as automatic rollouts.

The Node Gateway still owns all 60 public routes. Kubernetes operations use the bundled Go process by default.
