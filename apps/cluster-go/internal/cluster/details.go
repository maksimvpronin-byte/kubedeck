package cluster

import (
	"bytes"
	"context"
	"encoding/json"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"sigs.k8s.io/yaml"
)

func (c *Client) GetObject(owner, ctx context.Context, resource, namespace, name string) (*unstructured.Unstructured, error) {
	for attempt := 0; ; attempt++ {
		gvr, definition, builtin := builtinMapping(resource)
		var catalog *resourceCatalog
		var err error
		if !builtin {
			catalog, _, err = c.getCatalog(owner, ctx)
			if err != nil {
				return nil, err
			}
			gvr, definition, err = catalog.resolve(resource, "get")
		}
		var item *unstructured.Unstructured
		if err == nil {
			resource := c.objects.Resource(gvr)
			get := resource.Get
			if definition.Namespaced {
				scope := namespace
				if scope == "" || scope == "_cluster" {
					scope = c.namespace
				}
				get = resource.Namespace(scope).Get
			}
			item, err = get(ctx, name, metav1.GetOptions{})
		}
		if catalog != nil && attempt == 0 && ctx.Err() == nil && (meta.IsNoMatchError(err) || apierrors.IsNotFound(err)) {
			c.invalidateCatalog(catalog)
			continue
		}
		if err != nil {
			return nil, err
		}
		if item.GetKind() == "" {
			item.SetKind(definition.Kind)
		}
		if item.GetAPIVersion() == "" {
			item.SetAPIVersion(gvr.GroupVersion().String())
		}
		return item, nil
	}
}

// Render the live object, never the projected watch or a Secret list row.
// Like kubectl get -o yaml, omit server-managed bookkeeping only.
func (c *Client) ObjectYAML(owner, ctx context.Context, resource, namespace, name string) ([]byte, error) {
	item, err := c.GetObject(owner, ctx, resource, namespace, name)
	if err != nil {
		return nil, err
	}
	item.SetManagedFields(nil)
	data, err := json.Marshal(item.Object)
	if err != nil {
		return nil, err
	}
	if bytes.Contains(data, []byte("\u0085")) {
		// The YAML emitter folds NEXT LINE into a space. JSON is valid YAML
		// and keeps this character escaped even when the editor normalizes lines.
		data = bytes.ReplaceAll(data, []byte("\u0085"), []byte(`\u0085`))
		var formatted bytes.Buffer
		err = json.Indent(&formatted, data, "", "  ")
		data = formatted.Bytes()
	} else {
		data, err = yaml.JSONToYAML(data)
	}
	if len(data) > 16<<20 {
		return nil, ErrListTooLarge
	}
	return data, err
}

func (c *Client) ResourceEvents(ctx context.Context, namespace string) (*ObjectList, error) {
	if namespace == "_cluster" {
		namespace = ""
	}
	gvr := schema.GroupVersionResource{Version: "v1", Resource: "events"}
	return listPages(ctx, c.objects.Resource(gvr).Namespace(namespace), gvr,
		metav1.APIResource{Kind: "Event", Namespaced: true}, metav1.ListOptions{}, 16<<20)
}

func (c *Client) ServiceEndpointSlices(ctx context.Context, namespace, service string) (*ObjectList, error) {
	selector := labels.Set{"kubernetes.io/service-name": service}.AsSelector().String()
	gvr := schema.GroupVersionResource{Group: "discovery.k8s.io", Version: "v1", Resource: "endpointslices"}
	return listPages(ctx, c.objects.Resource(gvr).Namespace(namespace), gvr,
		metav1.APIResource{Kind: "EndpointSlice", Namespaced: true}, metav1.ListOptions{LabelSelector: selector}, 8<<20)
}
