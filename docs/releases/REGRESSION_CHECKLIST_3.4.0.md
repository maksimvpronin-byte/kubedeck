# KubeDeck 3.4.0 regression checklist

- [ ] Upgrade a 3.3.2 profile and verify the cluster list, namespace choices and table preferences.
- [ ] Save, rename, reopen and delete a layout for each supported table in both languages.
- [ ] Switch Service views during a port-forward and check the same local port.
- [ ] Check Node sorting with and without metrics and confirm bulk actions retain their original scope.
- [ ] Switch profiles during a request, interrupt one connection and verify recovery and session cleanup.
- [ ] Verify kubeconfig rollback, credential permissions and pinned tab identity.
- [ ] Check Windows, Linux and macOS packages, versions and update manifests.
- [ ] Confirm route ownership (Node 60 / Python 0) and verify that LLM settings survive the upgrade without exposing API keys.
