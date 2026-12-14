# KubeDeck 3.2.0 regression checklist

Expected public gateway ownership is **Node 60 / Python 0**. Go is the default cluster executor.

- [x] Check direct YAML reads, node scheduling conflicts, cancellation and uncertain writes with a simulated Kubernetes API.
- [x] Check table deltas, cache eviction and reconnects. Compare Watch timing with the 350 ms default.
- [x] Verify cluster labels in the 32 px and 36 px layouts.
- [x] Check Pod Follow, Deployment logs, ANSI colours, search, selection, filtered export and full downloads.
- [x] Check the default limits and settings changes in three simulated sessions, including a detached window. Verify cleanup over 20 cycles.
- [x] Verify the 3.2.0 source build (385 renderer and 276 Gateway tests), Go race tests, vet and release contract.
- [x] Validate macOS arm64 DMG, ZIP and update metadata.
- [ ] Validate Windows x64 installers, portable build, Linux AppImage and update metadata on native runners.
- [ ] Check installation, upgrade from 3.1.0, rollback, signing, notarization and automatic updates on supported platforms.
- [ ] Verify long-running logs and reconnects on a disposable Kubernetes cluster.
- [ ] Check LLM provider settings and a chat request with a configured test provider.
