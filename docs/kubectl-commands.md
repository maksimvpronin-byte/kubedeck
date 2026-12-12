# kubectl Commands

The Node Gateway runs the local client version check. Go launches system kubectl for CLI reads, printers, apply and resource actions. With direct API reads enabled, list and watch commands below describe equivalent operations. Pod exec, terminal, port forwarding and Secrets use client-go in both Go modes.

Command reference

```powershell
kubectl version --client -o json
kubectl --kubeconfig <file> cluster-info
kubectl --kubeconfig <file> get namespaces -o json
kubectl --kubeconfig <file> get pods -A -o json
kubectl --kubeconfig <file> get deployments -A -o json
kubectl --kubeconfig <file> get services -A -o json
kubectl --kubeconfig <file> get events -A -o json
kubectl --kubeconfig <file> get events -A --field-selector type=Warning -o json
kubectl --kubeconfig <file> get pod <name> -n <namespace> -o yaml
kubectl --kubeconfig <file> describe pod <name> -n <namespace>
kubectl --kubeconfig <file> logs <pod> -n <namespace> --tail=500
kubectl --kubeconfig <file> logs <pod> -n <namespace> -f --tail=500
```
