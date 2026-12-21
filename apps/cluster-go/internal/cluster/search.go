package cluster

import "slices"

// The dynamic LIST owns these maps. Trim them in place before encoding the
// page. Gateway scores JSON text (including annotations and the first 4000
// UTF-16 units of status) and builds podSummary only for the winning rows.
func projectSearchPod(item map[string]any) {
	keepSearchFields(item, "kind", "metadata", "spec", "status")
	metadata, _ := item["metadata"].(map[string]any)
	keepSearchFields(metadata, "uid", "name", "namespace", "creationTimestamp", "deletionTimestamp", "generation", "labels", "annotations", "ownerReferences")
	spec, _ := item["spec"].(map[string]any)
	keepSearchFields(spec, "type", "serviceName", "storageClassName", "ingressClassName", "names", "nodeName", "serviceAccountName", "overhead", "resources", "containers", "initContainers")
	for _, field := range []string{"containers", "initContainers"} {
		containers, _ := spec[field].([]any)
		for _, value := range containers {
			container, _ := value.(map[string]any)
			keepSearchFields(container, "name", "image", "resources", "ports", "restartPolicy")
			resources, _ := container["resources"].(map[string]any)
			keepSearchFields(resources, "requests", "limits")
			for _, section := range []string{"requests", "limits"} {
				values, _ := resources[section].(map[string]any)
				keepSearchFields(values, "cpu", "memory")
			}
			ports, _ := container["ports"].([]any)
			for _, value := range ports {
				port, _ := value.(map[string]any)
				keepSearchFields(port, "containerPort", "protocol", "name")
			}
		}
	}
}

func keepSearchFields(object map[string]any, fields ...string) {
	for key := range object {
		if !slices.Contains(fields, key) {
			delete(object, key)
		}
	}
}
