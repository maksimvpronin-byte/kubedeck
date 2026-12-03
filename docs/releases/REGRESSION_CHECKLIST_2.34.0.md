# KubeDeck 2.34.0 regression checklist

Expected gateway ownership is **Node 60 / Python 0**.

- [x] Run the source checks and verify release metadata for `v2.34.0`.
- [ ] Move Pod Terminal and Node SSH between the panel and their windows. Check that input, output, scrollback and resizing work through the move.
- [ ] Move Pod and Deployment logs between the drawer and their windows. Verify that Pod Follow stays connected, search and scroll state survive the move, and copy and download work from the window.
- [x] Verify the local Windows x64 MSI, installer and portable EXEs and Windows updater manifest.
- [ ] Confirm that the published release includes all Windows packages, macOS DMG and ZIP, Linux AppImage and three updater manifests.
- [ ] In a test cluster, keep a logs window open while running an LLM analysis from another pod. Check that the preview contains the selected pod and the approved context.
