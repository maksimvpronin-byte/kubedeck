# KubeDeck 3.3.0

- New optional **Deep Blue** appearance in Settings, with navy surfaces, clearer typography, and named resource tabs.
- Pin resource types in **Favorites** in the sidebar. Favorites stay on this device and open in the active cluster; they do not save cluster credentials or change the selected cluster.
- Existing themes, four-character cluster buttons, resource groupings, Pods columns, and CPU/memory bars remain available.

- Overview groups node capacity in a searchable table with CPU, memory, and storage bars.
- Cluster settings use a compact list with drag-to-reorder, custom sidebar labels, and a single editor for kubeconfig and display settings.
- Events shows all available events by default; Problems focuses on current issues. Completed Deployment rollouts are shown as healthy without hiding actual failures.
- Bulk deletion previews the exact commands and flags. The table footer is the single place for row counts and pagination.
- Help is searchable, and About puts updates and diagnostics up front.

The Node Gateway still owns all 60 public routes. Cluster operations still run through the bundled Go process by default; this release does not change the runtime.
