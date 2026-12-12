# KubeDeck 3.1.0 regression checklist

Expected public gateway ownership is **Node 60 / Python 0**. Go is the default cluster executor.

- [x] Compare live updates and deletions with full table responses for Pods, Deployments, Services and Nodes on a simulated Kubernetes API.
- [x] Check namespace changes, replacement UIDs, watch recovery and disconnect during a pending list.
- [x] Compare search ranking and namespace exclusions, and check cancellation and partial errors.
- [x] Exercise 20 table cycles and verify release of an idle watch with the normal timer.
- [ ] Install the packaged builds on macOS, Windows and Linux and exercise upgrades from 3.0.0 and rollback.
- [ ] Check signing, notarization and automatic updates on each supported platform.
- [ ] Repeat live changes and reconnects on a large disposable cluster.
- [ ] Keep live logs open during LLM analysis of a different Pod and check that the preview identifies the selected Pod.
