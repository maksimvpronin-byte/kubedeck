# KubeDeck 2.33.1 regression checklist

The expected gateway ownership is **Node 60 / Python 0**.

- [x] In the Mac app with a test cluster, sort Pods by restarts. Open and close a pod and confirm that the table keeps the same order and sort direction.
- [x] Confirm that a Kubernetes termination reason of `OOMKilled` appears next to the count and in Problems. Confirm that an `Error` with exit code 137 leaves the OOM marker absent.
- [x] Open the Columns menu and confirm that the width controls stay above the list and the last item can be reached by scrolling.
- [x] Run `npm run verify` and `npm run verify:release -- --tag v2.33.1`.
- [x] Confirm that About, Help and the running Electron package report 2.33.1.
- [ ] Run a pod LLM analysis on test data and confirm that it uses the selected pod and approved context.
- [ ] Verify that the Windows build produces the x64 MSI, installer EXE and portable EXE, and that `latest.yml` points to the installer EXE.
- [ ] Check the release for macOS DMG and ZIP, Linux AppImage and all three platform update manifests.
