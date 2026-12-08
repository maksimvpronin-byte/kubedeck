# KubeDeck 2.34.1 regression checklist

Expected gateway ownership is **Node 60 / Python 0**.

- [x] Run the source checks and verify release metadata for `v2.34.1`.
- [x] Verify that CPU quota rows display both values in cores at or above one core, show millicores below the threshold and retain the original quantities in the tooltip.
- [x] Confirm that the final lockfile resolves the patched versions of `ws`, `cross-spawn`, `tar`, `minimatch` and `glob`.
- [ ] Verify the Windows x64 MSI, installer and portable EXEs, the macOS arm64 DMG and ZIP, the Linux x64 AppImage and all three updater manifests.
- [ ] Check the Windows installer update metadata and confirm that the MSI payload omits the EXE updater configuration.
- [ ] In a test cluster, keep Pod Follow active while starting an LLM analysis from another pod. Check that the logs keep streaming and the analysis preview names the selected pod.
