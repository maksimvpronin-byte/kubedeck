# KubeDeck 3.3.1 regression checklist

- [ ] Confirm selected cluster, namespaces, resources and flags; only the resource list is copyable in bulk confirmation.
- [ ] Verify single Pod deletion and restart show options without an executable command.
- [ ] Verify a DaemonSet at zero, partial and complete rollout, plus the OnDelete strategy.
- [ ] Verify recurring and legacy Event timestamps and list ordering.
- [ ] Run source checks and verify Windows, macOS and Linux release assets.
- [ ] Confirm the runtime contract (Node 60 / Python 0) and unchanged LLM settings.
