# KubeDeck 3.3.3 regression checklist

- [ ] Switch clusters and namespaces during a simulated bulk request and check the displayed rows, selection and errors.
- [ ] Simulate a settings write failure and verify the original kubeconfig and cluster identity after reopening.
- [ ] Recreate a pinned Pod with another UID and confirm the tab reports the original as missing.
- [ ] Close a loading tab and confirm a late response leaves the drawer closed.
- [ ] Rename the cluster and check the pinned tab and confirmation dialog.
- [ ] Verify Windows, macOS and Linux packages and updater manifests.
- [ ] Confirm the runtime contract (Node 60 / Python 0) and unchanged LLM settings.
