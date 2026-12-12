# KubeDeck 3.0.0 regression checklist

Expected public gateway ownership is **Node 60 / Python 0**. The default cluster executor is Go.

- [x] Run the source checks and verify release metadata for `v3.0.0`.
- [x] Check the macOS arm64 DMG and ZIP, app signatures, updater manifest and bundled helper version.
- [x] Verify a clean profile and an upgrade from 2.x followed by rollback with the same cluster ID, kubeconfig and settings.
- [ ] Exercise Pod logs, terminal resize, forwarding, Secret conflicts and cancellation on a disposable cluster with the release build.
- [ ] Verify the Windows x64 MSI, installer, portable EXE and Linux x64 AppImage on their target systems.
- [ ] Test installation, automatic update and rollback on each supported OS. Check that the MSI excludes EXE updater configuration.
- [ ] Check the release signing identities and macOS notarization before distribution.
- [ ] Keep Pod Follow active during LLM analysis of another Pod and verify that the preview names the selected Pod.
