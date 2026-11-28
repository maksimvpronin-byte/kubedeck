# KubeDeck 2.33.2 regression checklist

The expected gateway ownership is **Node 60 / Python 0**.

- [x] Run the affected renderer tests for bulk actions across cluster switches,
  namespace navigation, pod usage refresh and resource watches.
- [ ] Run the full source checks and verify release metadata for `v2.33.2`.
- [ ] Confirm the release includes Windows MSI, installer and portable EXEs,
  macOS DMG and ZIP, Linux AppImage and three updater manifests.
- [ ] In a test cluster, open a pod, check Help and About for version 2.33.2,
  and verify that an LLM analysis uses the selected pod and approved context.
