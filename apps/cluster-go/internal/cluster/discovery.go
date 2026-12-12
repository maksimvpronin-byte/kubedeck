package cluster

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"

	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/restmapper"
)

type ResourceDefinition struct {
	Name       string `json:"name"`
	ShortNames string `json:"shortNames"`
	APIVersion string `json:"apiGroup"`
	Namespaced bool   `json:"namespaced"`
	Kind       string `json:"kind"`
	Verbs      string `json:"verbs"`
}

type resourceCatalog struct {
	rows      []ResourceDefinition
	mapper    meta.RESTMapper
	resources map[schema.GroupVersionResource]metav1.APIResource
}

type discoveryLoad struct {
	done    chan struct{}
	catalog *resourceCatalog
	err     error
}

// A generation owns both the cached catalog and the in-flight lookup. A
// reader's cancellation only abandons its own wait.
func (c *Client) Discover(owner, reader context.Context) ([]ResourceDefinition, bool, error) {
	catalog, cached, err := c.getCatalog(owner, reader)
	if err != nil {
		return nil, false, err
	}
	return catalog.rows, cached, nil
}

func (c *Client) getCatalog(owner, reader context.Context) (*resourceCatalog, bool, error) {
	if err := owner.Err(); err != nil {
		return nil, false, err
	}
	if err := reader.Err(); err != nil {
		return nil, false, err
	}
	c.discoveryMu.Lock()
	if time.Now().Before(c.catalogUntil) {
		rows := c.catalog
		c.discoveryMu.Unlock()
		return rows, true, nil
	}
	load := c.discoveryPending
	if load == nil {
		load = &discoveryLoad{done: make(chan struct{})}
		c.discoveryPending = load
		go c.loadCatalog(owner, load)
	}
	c.discoveryMu.Unlock()
	select {
	case <-reader.Done():
		return nil, false, reader.Err()
	case <-load.done:
		return load.catalog, false, load.err
	}
}

type discoveryTransport struct {
	base http.RoundTripper
	ctx  context.Context
}

func (t discoveryTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return t.base.RoundTrip(req.Clone(t.ctx))
}

func (c *Client) loadCatalog(owner context.Context, load *discoveryLoad) {
	ctx, cancel := context.WithTimeout(owner, 25*time.Second)
	defer cancel()
	catalog, complete, err := c.fetchCatalog(ctx)

	c.discoveryMu.Lock()
	defer c.discoveryMu.Unlock()
	if owner.Err() != nil {
		err = owner.Err()
	}
	if err == nil && complete {
		c.catalog = catalog
		c.catalogUntil = time.Now().Add(time.Minute)
	}
	load.catalog, load.err = catalog, err
	c.discoveryPending = nil
	close(load.done)
}

func (c *Client) fetchCatalog(ctx context.Context) (*resourceCatalog, bool, error) {
	httpClient := *c.http
	base := httpClient.Transport
	if base == nil {
		base = http.DefaultTransport
	}
	httpClient.Transport = discoveryTransport{base, ctx}
	client, err := discovery.NewDiscoveryClientForConfigAndClient(c.config, &httpClient)
	if err != nil {
		return nil, false, err
	}
	groups, lists, err := client.ServerGroupsAndResources()
	var partial *discovery.ErrGroupDiscoveryFailed
	if err != nil && (!errors.As(err, &partial) || len(lists) == 0) {
		return nil, false, err
	}
	resources := make(map[schema.GroupVersionResource]metav1.APIResource)
	byVersion := make(map[string][]metav1.APIResource)
	for _, list := range lists {
		version, parseErr := schema.ParseGroupVersion(list.GroupVersion)
		if parseErr != nil {
			continue
		}
		byVersion[list.GroupVersion] = list.APIResources
		for _, resource := range list.APIResources {
			resources[version.WithResource(resource.Name)] = resource
		}
	}
	rows := make([]ResourceDefinition, 0)
	mappings := make([]*restmapper.APIGroupResources, 0, len(groups))
	for _, group := range groups {
		mapping := &restmapper.APIGroupResources{Group: *group, VersionedResources: make(map[string][]metav1.APIResource)}
		versions := slices.Clone(group.Versions)
		sort.SliceStable(versions, func(i, j int) bool {
			return versions[i].Version == group.PreferredVersion.Version && versions[j].Version != group.PreferredVersion.Version
		})
		seen := make(map[string]bool)
		for _, version := range versions {
			apiResources := byVersion[version.GroupVersion]
			mapping.VersionedResources[version.Version] = apiResources
			for _, resource := range apiResources {
				if strings.Contains(resource.Name, "/") || seen[resource.Name] {
					continue
				}
				seen[resource.Name] = true
				if !slices.Contains(resource.Verbs, "list") {
					continue
				}
				rows = append(rows, ResourceDefinition{
					Name: resource.Name, ShortNames: strings.Join(resource.ShortNames, ","), APIVersion: version.GroupVersion,
					Namespaced: resource.Namespaced, Kind: resource.Kind, Verbs: strings.Join(resource.Verbs, ","),
				})
			}
		}
		mappings = append(mappings, mapping)
	}
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].APIVersion == rows[j].APIVersion {
			return rows[i].Name < rows[j].Name
		}
		return rows[i].APIVersion < rows[j].APIVersion
	})
	return &resourceCatalog{rows, restmapper.NewDiscoveryRESTMapper(mappings), resources}, err == nil, nil
}

func (c *Client) invalidateCatalog(catalog *resourceCatalog) {
	c.discoveryMu.Lock()
	defer c.discoveryMu.Unlock()
	if c.catalog == catalog {
		c.catalogUntil = time.Time{}
	}
}
