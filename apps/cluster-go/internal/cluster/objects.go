package cluster

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
)

const maxListBytes = 64 << 20

var ErrListTooLarge = errors.New("Kubernetes list exceeds its size limit")

type ObjectList struct {
	Kind       string            `json:"kind"`
	APIVersion string            `json:"apiVersion"`
	Items      []json.RawMessage `json:"items"`
	Metadata   metav1.ListMeta   `json:"metadata,omitempty"`
}

func (catalog *resourceCatalog) resolve(name, verb string) (schema.GroupVersionResource, metav1.APIResource, error) {
	explicit, unversioned := schema.ParseResourceArg(name)
	if explicit != nil {
		if resource, exists := catalog.resources[*explicit]; exists && slices.Contains(resource.Verbs, verb) {
			return *explicit, resource, nil
		}
	}
	query := unversioned.WithVersion("")
	mapped, err := catalog.mapper.ResourceFor(query)
	if err != nil && meta.IsNoMatchError(err) {
		alias := ""
		for _, row := range catalog.rows {
			version, versionErr := schema.ParseGroupVersion(row.APIVersion)
			if versionErr != nil || (query.Group != "" && query.Group != version.Group) || !slices.Contains(strings.Split(row.ShortNames, ","), query.Resource) {
				continue
			}
			if alias != "" && alias != version.WithResource(row.Name).String() {
				return schema.GroupVersionResource{}, metav1.APIResource{}, errors.New("ambiguous Kubernetes resource short name")
			}
			mapped, alias = version.WithResource(row.Name), version.WithResource(row.Name).String()
		}
		if alias != "" {
			err = nil
		}
	}
	resource, exists := catalog.resources[mapped]
	if err == nil && (!exists || !slices.Contains(resource.Verbs, verb)) {
		err = &meta.NoResourceMatchError{PartialResource: query}
	}
	return mapped, resource, err
}

func (c *Client) ListObjects(owner, reader context.Context, name, namespace string) (*ObjectList, error) {
	for attempt := 0; ; attempt++ {
		catalog, _, err := c.getCatalog(owner, reader)
		if err != nil {
			return nil, err
		}
		gvr, resource, err := catalog.resolve(name, "list")
		var result *ObjectList
		if err == nil {
			result, err = c.listAllPages(reader, gvr, resource, namespace, "", maxListBytes)
		}
		if attempt == 0 && reader.Err() == nil && (meta.IsNoMatchError(err) || apierrors.IsNotFound(err)) {
			c.invalidateCatalog(catalog)
			continue
		}
		return result, err
	}
}

func (c *Client) listAllPages(ctx context.Context, gvr schema.GroupVersionResource, definition metav1.APIResource, namespace, selector string, limitBytes int) (*ObjectList, error) {
	return listPages(ctx, c.objectScope(gvr, definition, namespace), gvr, definition, metav1.ListOptions{LabelSelector: selector}, limitBytes)
}

func listPages(ctx context.Context, resource dynamic.ResourceInterface, gvr schema.GroupVersionResource, definition metav1.APIResource, options metav1.ListOptions, limitBytes int) (*ObjectList, error) {
	return listProjectedPages(ctx, resource, gvr, definition, options, limitBytes, nil)
}

func listProjectedPages(ctx context.Context, resource dynamic.ResourceInterface, gvr schema.GroupVersionResource, definition metav1.APIResource, options metav1.ListOptions, limitBytes int, project func(map[string]any)) (*ObjectList, error) {
	result := &ObjectList{
		Kind: definition.Kind + "List", APIVersion: gvr.GroupVersion().String(), Items: make([]json.RawMessage, 0),
	}
	options.Limit = 500
	size := 1024 // Leave room for the enclosing JSON object.
	seenTokens := make(map[string]bool)
	for page := 0; page < 10_000; page++ {
		items, err := resource.List(ctx, options)
		if err != nil {
			return nil, err
		}
		if page == 0 {
			result.Metadata.ResourceVersion = items.GetResourceVersion()
		}
		for _, item := range items.Items {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			if item.GetKind() == "" {
				item.SetKind(definition.Kind)
			}
			if item.GetAPIVersion() == "" {
				item.SetAPIVersion(result.APIVersion)
			}
			if gvr.Group == "" && gvr.Resource == "secrets" {
				item = secretListItem(item)
			}
			if project != nil {
				project(item.Object)
			}
			data, err := json.Marshal(item.Object)
			if err != nil {
				return nil, err
			}
			size += len(data) + 1
			if size > limitBytes {
				return nil, ErrListTooLarge
			}
			result.Items = append(result.Items, data)
		}
		next := items.GetContinue()
		if next == "" {
			return result, ctx.Err()
		}
		if seenTokens[next] {
			return nil, errors.New("Kubernetes repeated a list continuation token")
		}
		seenTokens[next] = true
		options.Continue = next
	}
	return nil, ErrListTooLarge
}

func (c *Client) objectScope(gvr schema.GroupVersionResource, definition metav1.APIResource, namespace string) dynamic.ResourceInterface {
	resource := c.objects.Resource(gvr)
	if !definition.Namespaced {
		return resource
	}
	switch namespace {
	case "", "_cluster":
		namespace = c.namespace
	case "=all":
		namespace = "all"
	case "all":
		namespace = ""
	}
	return resource.Namespace(namespace)
}

func secretListItem(item unstructured.Unstructured) unstructured.Unstructured {
	keys := make(map[string]any)
	for _, field := range []string{"data", "stringData"} {
		values, _, _ := unstructured.NestedMap(item.Object, field)
		for key := range values {
			keys[key] = ""
		}
	}
	metadata, _, _ := unstructured.NestedMap(item.Object, "metadata")
	safeMetadata := make(map[string]any)
	for _, field := range []string{"uid", "name", "namespace", "creationTimestamp", "deletionTimestamp", "generation", "labels", "ownerReferences"} {
		if value, ok := metadata[field]; ok {
			safeMetadata[field] = value
		}
	}
	return unstructured.Unstructured{Object: map[string]any{
		"apiVersion": item.GetAPIVersion(), "kind": item.GetKind(), "metadata": safeMetadata, "data": keys,
		"type": item.Object["type"], "immutable": item.Object["immutable"],
	}}
}
