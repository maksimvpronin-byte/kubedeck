# KubeDeck 2.34.1

In ResourceQuota summaries, CPU usage and the configured quota now share a unit. A row such as `22500m / 40` reads `22.5 / 40 cores`. If both values are below one core, the row uses millicores. Hover over the values to see the original Kubernetes quantities.

The desktop app includes `ws` 8.23.1 with the WebSocket security fix. The build toolchain also updates `cross-spawn`, `tar`, `minimatch` and `glob` to address the dependency audit findings.

The Windows x64 release includes an MSI, an installer EXE and a portable EXE. Update MSI installations with the newer MSI from Releases. The Node-only gateway provides 60 routes.

[Regression checklist](https://github.com/maksimvpronin-byte/kubedeck/blob/v2.34.1/docs/releases/REGRESSION_CHECKLIST_2.34.1.md)
