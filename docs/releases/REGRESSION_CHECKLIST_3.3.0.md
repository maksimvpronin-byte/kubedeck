# KubeDeck 3.3.0 regression checklist

- [ ] Preview Deep Blue in Settings, cancel, and check that the original theme returns.
- [ ] Save Deep Blue, restart, and confirm the startup and resource screens use the new palette.
- [ ] Switch back to a previous theme and confirm its original palette and icon-only resource tabs.
- [ ] Pin Pods and Deployments, restart, open each pin, and remove one.
- [ ] Switch clusters with the four-character buttons; verify a pin opens in the active cluster.
- [ ] Check column preferences and separate CPU and memory bars remain intact.
- [ ] Validate Windows, macOS and Linux packaging before publishing.
- [ ] Confirm the runtime contract is unchanged (Node 60 / Python 0) and run the cluster gateway regressions.
- [ ] Open the LLM settings and confirm they are unchanged.
