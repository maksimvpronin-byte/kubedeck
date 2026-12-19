# KubeDeck 3.3.3

- Finishing a bulk operation after switching clusters or namespaces leaves the current table and selection intact.
- If saving cluster settings fails after a kubeconfig replacement, KubeDeck restores the previous file and releases cached connections.
- Pinned tabs check the resource UID before reopening, ignore late responses after closing, and show the current cluster name after a rename.

The Node Gateway still owns all 60 public routes. Kubernetes operations use the bundled Go process by default.
