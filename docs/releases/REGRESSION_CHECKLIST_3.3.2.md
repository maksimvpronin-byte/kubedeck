# KubeDeck 3.3.2 regression checklist

- [ ] Verify same-named Pods show distinct namespaces in delete and restart confirmations. Confirm cluster-scoped targets are marked as such.
- [ ] Confirm Pod force-delete flags and the non-force restart options; no runnable delete command is offered.
- [ ] Verify recent warnings and the Events feed use each event series' latest observation, retaining legacy timestamp fallbacks.
- [ ] Verify Overview agrees with DaemonSets during missing, zero, partial and complete rollout counts, including OnDelete.
- [ ] Run source checks and verify Windows, macOS and Linux release assets.
- [ ] Confirm the runtime contract (Node 60 / Python 0) and unchanged LLM settings.
