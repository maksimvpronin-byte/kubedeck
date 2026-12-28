# KubeDeck 3.4.0

Open the column menu, arrange the table and save the layout under a name. For example, keep a compact view for routine checks and a second view with more columns for troubleshooting.

## Changes since 3.3.2

- Save, rename and switch between named views for Pods, Deployments, StatefulSets, DaemonSets, Nodes and Services. The column menu remembers column order, visibility, widths, fill mode and sorting separately for each resource type.
- Switching views preserves the current filter and selection. Saved views stay on this computer and exclude resource data.
- Switching clusters or namespaces during a bulk operation no longer lets late results overwrite the active table. Pinned tabs check resource identity before reopening.
- KubeDeck restores the original kubeconfig if saving its replacement fails. Profile migration and session cleanup have additional safeguards.
- Automatic layout saves preserve existing preferences if local storage cannot be read. Port Forwards now follows the selected interface language.
- Pod terminals keep the first prompt even when it arrives with the connection acknowledgement.

You can upgrade directly from 3.3.2. The 3.3.3 tag did not ship as a public release.

The Node Gateway serves all 60 public routes. The bundled Go process handles Kubernetes operations by default.
