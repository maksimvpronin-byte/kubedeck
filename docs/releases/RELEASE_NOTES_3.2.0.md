# KubeDeck 3.2.0

## Logs and history

You can scroll back while Pod Follow continues, search across the retained history and copy a selection spanning several screens. Scroll to the bottom to resume automatic scrolling. Pod and Deployment logs render only the rows near the viewport.

**Upgrading changes local log retention.** Each session keeps up to 100,000 lines and 32 MiB of UTF-8 text by default. All log windows share 128 MiB. These limits apply to text only. KubeDeck also uses memory for highlighting, search and the interface.

Choose **Settings → General → Log history** to adjust the limits. Saving a lower limit can immediately remove older lines from open windows. A notice shows the number removed. Raising a limit cannot restore discarded lines. Full download requests the logs still available from Kubernetes. Local retention never deletes cluster logs.

## Cluster navigation and diagnostics

- Cluster buttons show up to four characters and adapt to the available space.
- Watch and cache diagnostics show row updates, evictions and reasons for full reloads. Tables share a bounded cache across clusters.
- In direct API mode, KubeDeck uses client-go to read YAML and to cordon or uncordon nodes. If a node update has an uncertain outcome, KubeDeck checks its state without repeating the write.

## Compatibility

Existing settings and kubeconfigs remain in place. The Node Gateway serves all 60 public routes and uses the bundled Go process for cluster access by default. Keep system kubectl available for describe, apply, dry-run, drain and CLI mode.

[Interface measurements](https://github.com/maksimvpronin-byte/kubedeck/blob/v3.2.0/docs/ui-performance-plan.md) · [Regression checklist](https://github.com/maksimvpronin-byte/kubedeck/blob/v3.2.0/docs/releases/REGRESSION_CHECKLIST_3.2.0.md)
