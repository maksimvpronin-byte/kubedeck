package cluster

import (
	"context"
	"encoding/json"
	"strings"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// Stable built-ins must still work when discovery is forbidden or slow.
type builtinResource struct {
	group, kind   string
	clusterScoped bool
}

var builtinResources = map[string]builtinResource{
	"pods":                      {"", "Pod", false},
	"services":                  {"", "Service", false},
	"serviceaccounts":           {"", "ServiceAccount", false},
	"endpoints":                 {"", "Endpoints", false},
	"events":                    {"", "Event", false},
	"nodes":                     {"", "Node", true},
	"namespaces":                {"", "Namespace", true},
	"persistentvolumes":         {"", "PersistentVolume", true},
	"persistentvolumeclaims":    {"", "PersistentVolumeClaim", false},
	"resourcequotas":            {"", "ResourceQuota", false},
	"configmaps":                {"", "ConfigMap", false},
	"secrets":                   {"", "Secret", false},
	"deployments":               {"apps", "Deployment", false},
	"replicasets":               {"apps", "ReplicaSet", false},
	"statefulsets":              {"apps", "StatefulSet", false},
	"daemonsets":                {"apps", "DaemonSet", false},
	"jobs":                      {"batch", "Job", false},
	"cronjobs":                  {"batch", "CronJob", false},
	"ingresses":                 {"networking.k8s.io", "Ingress", false},
	"endpointslices":            {"discovery.k8s.io", "EndpointSlice", false},
	"roles":                     {"rbac.authorization.k8s.io", "Role", false},
	"rolebindings":              {"rbac.authorization.k8s.io", "RoleBinding", false},
	"clusterroles":              {"rbac.authorization.k8s.io", "ClusterRole", true},
	"clusterrolebindings":       {"rbac.authorization.k8s.io", "ClusterRoleBinding", true},
	"customresourcedefinitions": {"apiextensions.k8s.io", "CustomResourceDefinition", true},
	"storageclasses":            {"storage.k8s.io", "StorageClass", true},
}

func builtinMapping(resource string) (schema.GroupVersionResource, metav1.APIResource, bool) {
	plural, group, _ := strings.Cut(resource, ".")
	if builtin, ok := builtinResources[plural]; ok && (group == "" || group == builtin.group) {
		return schema.GroupVersionResource{Group: builtin.group, Version: "v1", Resource: plural}, metav1.APIResource{Kind: builtin.kind, Namespaced: !builtin.clusterScoped}, true
	}
	return schema.GroupVersionResource{}, metav1.APIResource{}, false
}
func (c *Client) panelMapping(owner, ctx context.Context, resource, verb string) (schema.GroupVersionResource, metav1.APIResource, error) {
	if gvr, definition, ok := builtinMapping(resource); ok {
		return gvr, definition, nil
	}
	catalog, _, err := c.getCatalog(owner, ctx)
	if err != nil {
		return schema.GroupVersionResource{}, metav1.APIResource{}, err
	}
	return catalog.resolve(resource, verb)
}

func (c *Client) PanelObjects(owner, ctx context.Context, panel, resource, namespace, name string) (*ObjectList, error) {
	verb := "list"
	if name != "" {
		verb = "get"
	}
	gvr, definition, err := c.panelMapping(owner, ctx, resource, verb)
	if err != nil {
		return nil, err
	}
	if name != "" {
		scoped := c.objects.Resource(gvr)
		get := scoped.Get
		if definition.Namespaced {
			if namespace == "" || namespace == "_cluster" {
				namespace = c.namespace
			}
			get = scoped.Namespace(namespace).Get
		}
		item, err := get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return nil, err
		}
		if gvr.Group == "" && gvr.Resource == "secrets" {
			safe := secretListItem(*item)
			item = &safe
		}
		data, err := json.Marshal(item.Object)
		if err != nil {
			return nil, err
		}
		if len(data) > 16<<20-1024 {
			return nil, ErrListTooLarge
		}
		return &ObjectList{Kind: definition.Kind + "List", APIVersion: gvr.GroupVersion().String(), Items: []json.RawMessage{data}}, nil
	}
	options := metav1.ListOptions{}
	limit := 12 << 20
	if panel == "overview" || panel == "problems" {
		limit = maxListBytes
		if resource == "events" {
			options.FieldSelector = "type=Warning"
		}
	}
	var project func(map[string]any)
	if panel == "search" && gvr.Group == "" && gvr.Resource == "pods" {
		project = projectSearchPod
	}
	return listProjectedPages(ctx, c.objectScope(gvr, definition, namespace), gvr, definition, options, limit, project)
}
