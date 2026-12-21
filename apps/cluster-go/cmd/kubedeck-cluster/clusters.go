package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	coreapi "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	"kubedeck/cluster-go/internal/cluster"
)

func (entry registeredCluster) current() bool {
	if entry.revision == "" {
		return true
	}
	file, err := os.Open(entry.kubeconfig)
	if err != nil {
		return false
	}
	defer file.Close()
	h := sha256.New()
	_, err = io.Copy(h, file)
	return err == nil && hex.EncodeToString(h.Sum(nil)) == entry.revision
}

type registeredCluster struct {
	revision   string
	kubeconfig string
	client     *cluster.Client
	lifetime   context.Context
}

type clusterRegistry struct {
	mu      sync.Mutex
	clients map[string]registeredCluster
	watches map[string]*cluster.ObjectWatch
}

func newClusterRegistry() clusterRegistry {
	return clusterRegistry{clients: make(map[string]registeredCluster), watches: make(map[string]*cluster.ObjectWatch)}
}

func (registry *clusterRegistry) register(w http.ResponseWriter, r *http.Request) {
	var profile struct {
		Revision   string `json:"revision"`
		Generation string `json:"generation"`
		Kubeconfig string `json:"kubeconfig"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10)).Decode(&profile); err != nil || len(profile.Generation) != 36 {
		http.Error(w, "Invalid cluster registration", http.StatusBadRequest)
		return
	}
	if !filepath.IsAbs(profile.Kubeconfig) {
		http.Error(w, "Invalid selected kubeconfig", http.StatusBadRequest)
		return
	}
	// The CLI runs kubectl's own kubeconfig loader. Keep its lease available
	// even when the native client cannot load an authentication profile.
	entry := registeredCluster{revision: profile.Revision, kubeconfig: profile.Kubeconfig}
	if !entry.current() {
		w.WriteHeader(409)
		return
	}
	client, _ := cluster.Open(profile.Kubeconfig)
	if !entry.current() {
		w.WriteHeader(409)
		return
	}
	lifetime := r.Context()
	registry.mu.Lock()
	if _, exists := registry.clients[profile.Generation]; exists {
		registry.mu.Unlock()
		http.Error(w, "Cluster generation already registered", http.StatusConflict)
		return
	}
	registry.clients[profile.Generation] = registeredCluster{revision: profile.Revision, kubeconfig: profile.Kubeconfig, client: client, lifetime: lifetime}
	registry.mu.Unlock()
	defer func() {
		registry.mu.Lock()
		delete(registry.clients, profile.Generation)
		registry.mu.Unlock()
	}()

	// The authenticated request is the lease. Closing its socket invalidates
	// the generation even when registration and disconnect overlap.
	controller := http.NewResponseController(w)
	if err := controller.SetWriteDeadline(time.Time{}); err != nil {
		return
	}
	if controller.Flush() == nil {
		<-lifetime.Done()
	}
}

func (registry *clusterRegistry) namespaces(w http.ResponseWriter, r *http.Request) {
	registry.mu.Lock()
	entry, exists := registry.clients[r.URL.Query().Get("generation")]
	registry.mu.Unlock()
	if !exists || entry.lifetime.Err() != nil {
		http.Error(w, "Cluster generation is disconnected", http.StatusGone)
		return
	}
	if entry.client == nil {
		http.Error(w, "Unable to load selected kubeconfig", http.StatusBadGateway)
		return
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(32 * time.Second))
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	stop := context.AfterFunc(entry.lifetime, cancel)
	defer stop()
	defer cancel()
	if entry.lifetime.Err() != nil {
		cancel()
	}

	list, err := entry.client.ListNamespaces(ctx)
	switch {
	case ctx.Err() != nil || entry.lifetime.Err() != nil:
		http.Error(w, "Namespace request canceled", http.StatusRequestTimeout)
	case apierrors.IsUnauthorized(err):
		http.Error(w, "Namespace authentication required", http.StatusUnauthorized)
	case apierrors.IsForbidden(err):
		http.Error(w, "Namespace listing forbidden", http.StatusForbidden)
	case err != nil:
		http.Error(w, "Namespace listing failed", http.StatusBadGateway)
	default:
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(list)
	}
}

func (registry *clusterRegistry) followPodLogs(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	tail, err := strconv.ParseInt(query.Get("tail"), 10, 64)
	pod, namespace := query.Get("pod"), query.Get("namespace")
	if err != nil || tail < 1 || tail > 10_000 || pod == "" || namespace == "" {
		http.Error(w, "Invalid log target", http.StatusBadRequest)
		return
	}
	registry.mu.Lock()
	entry, exists := registry.clients[query.Get("generation")]
	registry.mu.Unlock()
	if !exists || entry.lifetime.Err() != nil {
		http.Error(w, "Cluster generation is disconnected", http.StatusGone)
		return
	}
	if entry.client == nil {
		http.Error(w, "Unable to load selected kubeconfig", http.StatusBadGateway)
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	stop := context.AfterFunc(entry.lifetime, cancel)
	defer stop()
	defer cancel()
	if entry.lifetime.Err() != nil {
		cancel()
	}

	controller := http.NewResponseController(w)
	if err := controller.SetWriteDeadline(time.Time{}); err != nil {
		return
	}
	body, err := entry.client.FollowPodLogs(ctx, namespace, pod, coreapi.PodLogOptions{
		Follow: true, TailLines: &tail, Container: query.Get("container"),
		Previous: query.Get("previous") == "true", Timestamps: query.Get("timestamps") == "true",
	})
	if err != nil {
		switch {
		case apierrors.IsUnauthorized(err):
			http.Error(w, "Pod log access unauthorized", http.StatusUnauthorized)
		case apierrors.IsForbidden(err):
			http.Error(w, "Pod log access forbidden", http.StatusForbidden)
		case apierrors.IsNotFound(err):
			http.Error(w, "Pod log target not found", http.StatusNotFound)
		default:
			http.Error(w, "Unable to open pod logs", http.StatusBadGateway)
		}
		return
	}
	defer body.Close()

	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	if controller.Flush() != nil {
		return
	}
	buffer := make([]byte, 16<<10)
	for {
		n, readErr := body.Read(buffer)
		if n > 0 {
			if _, err := w.Write(buffer[:n]); err != nil || controller.Flush() != nil {
				return
			}
		}
		if readErr == io.EOF || ctx.Err() != nil {
			return
		}
		if readErr != nil {
			// A partial response must not look like a clean EOF to the Gateway.
			panic(http.ErrAbortHandler)
		}
	}
}

func (registry *clusterRegistry) discover(w http.ResponseWriter, r *http.Request) {
	registry.mu.Lock()
	entry, exists := registry.clients[r.URL.Query().Get("generation")]
	registry.mu.Unlock()
	if !exists || entry.lifetime.Err() != nil {
		http.Error(w, "Cluster generation is disconnected", http.StatusGone)
		return
	}
	if entry.client == nil {
		http.Error(w, "Unable to load selected kubeconfig", http.StatusBadGateway)
		return
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(28 * time.Second))
	items, cached, err := entry.client.Discover(entry.lifetime, r.Context())
	if err != nil {
		switch {
		case apierrors.IsForbidden(err):
			http.Error(w, "Resource discovery forbidden", http.StatusForbidden)
		case apierrors.IsUnauthorized(err):
			http.Error(w, "Resource discovery authentication required", http.StatusUnauthorized)
		default:
			http.Error(w, "Resource discovery failed", http.StatusBadGateway)
		}
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(struct {
		Items  []cluster.ResourceDefinition `json:"items"`
		Cached bool                         `json:"cached"`
	}{items, cached})
}

func (registry *clusterRegistry) listObjects(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	name, namespace := query.Get("resource"), query.Get("namespace")
	if len(name) == 0 || len(name) > 128 || len(namespace) > 253 {
		http.Error(w, "Invalid resource list scope", http.StatusBadRequest)
		return
	}
	registry.mu.Lock()
	entry, exists := registry.clients[query.Get("generation")]
	registry.mu.Unlock()
	if !exists || entry.lifetime.Err() != nil {
		http.Error(w, "Cluster generation is disconnected", http.StatusGone)
		return
	}
	if entry.client == nil {
		http.Error(w, "Unable to load selected kubeconfig", http.StatusBadGateway)
		return
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(49 * time.Second))
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	stop := context.AfterFunc(entry.lifetime, cancel)
	defer stop()
	defer cancel()
	if entry.lifetime.Err() != nil {
		cancel()
	}

	var items any
	var err error
	switch panel := query.Get("panel"); panel {
	case "":
		items, err = entry.client.ListObjects(entry.lifetime, ctx, name, namespace)
	case "overview", "problems", "search", "related":
		items, err = entry.client.PanelObjects(entry.lifetime, ctx, panel, name, namespace, query.Get("name"))
	default:
		http.Error(w, "Invalid panel", http.StatusBadRequest)
		return
	}
	switch {
	case ctx.Err() != nil || entry.lifetime.Err() != nil:
		http.Error(w, "Resource list canceled", http.StatusRequestTimeout)
	case apierrors.IsForbidden(err):
		http.Error(w, "Resource list forbidden", http.StatusForbidden)
	case apierrors.IsUnauthorized(err):
		http.Error(w, "Resource list authentication required", http.StatusUnauthorized)
	case meta.IsNoMatchError(err) || apierrors.IsNotFound(err):
		http.Error(w, "Resource not found", http.StatusNotFound)
	case errors.Is(err, cluster.ErrListTooLarge):
		http.Error(w, "Resource list exceeds its size limit", http.StatusRequestEntityTooLarge)
	case err != nil:
		http.Error(w, "Resource list failed", http.StatusBadGateway)
	default:
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(items)
	}
}

func (registry *clusterRegistry) watchObjects(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	generation, id := query.Get("generation"), query.Get("watchId")
	resource, namespace := query.Get("resource"), query.Get("namespace")
	if len(id) != 36 || len(resource) == 0 || len(resource) > 128 || len(namespace) > 253 {
		http.Error(w, "Invalid watch parameters", http.StatusBadRequest)
		return
	}
	registry.mu.Lock()
	entry, exists := registry.clients[generation]
	registry.mu.Unlock()
	if !exists || entry.lifetime.Err() != nil {
		http.Error(w, "Cluster generation is disconnected", http.StatusGone)
		return
	}
	if entry.client == nil {
		http.Error(w, "Unable to load selected kubeconfig", http.StatusBadGateway)
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	stop := context.AfterFunc(entry.lifetime, cancel)
	defer stop()
	defer cancel()
	controller := http.NewResponseController(w)
	if err := controller.SetWriteDeadline(time.Time{}); err != nil {
		return
	}
	snapshot, err := entry.client.StartWatch(entry.lifetime, ctx, resource, namespace, query.Get("compact") == "true")
	if err != nil {
		switch {
		case apierrors.IsForbidden(err):
			http.Error(w, "Resource watch forbidden", http.StatusForbidden)
		case apierrors.IsUnauthorized(err):
			http.Error(w, "Resource watch authentication required", http.StatusUnauthorized)
		case meta.IsNoMatchError(err) || apierrors.IsNotFound(err):
			http.Error(w, "Watch resource not found", http.StatusNotFound)
		default:
			http.Error(w, "Resource watch failed", http.StatusBadGateway)
		}
		return
	}
	key := generation + "/" + id
	registry.mu.Lock()
	if _, exists := registry.watches[key]; exists {
		registry.mu.Unlock()
		http.Error(w, "Watch already exists", http.StatusConflict)
		return
	}
	registry.watches[key] = snapshot
	registry.mu.Unlock()
	defer func() {
		registry.mu.Lock()
		delete(registry.watches, key)
		registry.mu.Unlock()
	}()

	w.Header().Set("Content-Type", "application/x-ndjson")
	if err := controller.Flush(); err != nil {
		return
	}
	encoder := json.NewEncoder(w)
	emit := func(notice cluster.WatchNotice) error {
		if err := controller.SetWriteDeadline(time.Now().Add(5 * time.Second)); err != nil {
			cancel()
			return err
		}
		if err := encoder.Encode(notice); err != nil {
			cancel()
			return err
		}
		if err := controller.Flush(); err != nil {
			cancel()
			return err
		}
		return nil
	}
	if err := snapshot.Run(ctx, emit); err != nil && ctx.Err() == nil {
		_ = emit(cluster.WatchNotice{Type: "FAILED", Code: cluster.WatchErrorCode(err)})
	}
}

func (registry *clusterRegistry) watchSnapshot(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	generation := query.Get("generation")
	registry.mu.Lock()
	entry, exists := registry.clients[generation]
	snapshot := registry.watches[generation+"/"+query.Get("watchId")]
	registry.mu.Unlock()
	if !exists || entry.lifetime.Err() != nil || snapshot == nil {
		http.Error(w, "Watch is gone", http.StatusGone)
		return
	}
	data, synced := snapshot.SnapshotSince(query.Get("namespace"), query.Get("since"))
	if !synced {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(data)
}

func (registry *clusterRegistry) objectDetails(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	name, namespace, resource := query.Get("name"), query.Get("namespace"), query.Get("resource")
	operation := query.Get("operation")
	if len(name) == 0 || len(name) > 253 || len(namespace) > 253 || len(resource) > 128 ||
		(operation != "events" && operation != "endpoints" && operation != "yaml") ||
		(operation == "endpoints" && (namespace == "" || namespace == "_cluster")) {
		http.Error(w, "Invalid resource detail parameters", http.StatusBadRequest)
		return
	}
	registry.mu.Lock()
	entry, exists := registry.clients[query.Get("generation")]
	registry.mu.Unlock()
	if !exists || entry.lifetime.Err() != nil {
		http.Error(w, "Cluster generation is disconnected", http.StatusGone)
		return
	}
	if entry.client == nil {
		http.Error(w, "Unable to load selected kubeconfig", http.StatusBadGateway)
		return
	}
	timeout := 60 * time.Second
	if operation == "yaml" {
		timeout = 30 * time.Second
	}
	if operation == "endpoints" {
		timeout = 15 * time.Second
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(timeout + 2*time.Second))
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	stop := context.AfterFunc(entry.lifetime, cancel)
	defer stop()
	defer cancel()
	if entry.lifetime.Err() != nil {
		cancel()
	}

	var object any
	var events *cluster.ObjectList
	var manifest []byte
	var err error
	if operation == "yaml" {
		manifest, err = entry.client.ObjectYAML(entry.lifetime, ctx, resource, namespace, name)
	} else if operation == "endpoints" {
		object, err = entry.client.ServiceEndpointSlices(ctx, namespace, name)
	} else {
		target, getErr := entry.client.GetObject(entry.lifetime, ctx, resource, namespace, name)
		if getErr != nil {
			err = getErr
		} else {
			object = map[string]any{
				"kind": target.GetKind(), "apiVersion": target.GetAPIVersion(),
				"metadata": map[string]any{"uid": target.GetUID(), "name": target.GetName(), "namespace": target.GetNamespace()},
			}
			events, err = entry.client.ResourceEvents(ctx, namespace)
		}
	}
	switch {
	case ctx.Err() != nil:
		http.Error(w, "Resource detail request timed out", http.StatusRequestTimeout)
	case apierrors.IsForbidden(err):
		http.Error(w, "Resource detail access forbidden", http.StatusForbidden)
	case apierrors.IsUnauthorized(err):
		http.Error(w, "Resource detail authentication required", http.StatusUnauthorized)
	case meta.IsNoMatchError(err) || apierrors.IsNotFound(err):
		http.Error(w, "Resource detail target not found", http.StatusNotFound)
	case errors.Is(err, cluster.ErrListTooLarge):
		http.Error(w, "Resource detail exceeds its size limit", http.StatusRequestEntityTooLarge)
	case err != nil:
		http.Error(w, "Resource detail request failed", http.StatusBadGateway)
	case operation == "yaml":
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(manifest)
	default:
		w.Header().Set("Content-Type", "application/json")
		if operation == "events" {
			_ = json.NewEncoder(w).Encode(map[string]any{"target": object, "items": events.Items})
		} else {
			_ = json.NewEncoder(w).Encode(object)
		}
	}
}

func (registry *clusterRegistry) metrics(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	registry.mu.Lock()
	entry, exists := registry.clients[query.Get("generation")]
	registry.mu.Unlock()
	if !exists || entry.lifetime.Err() != nil {
		http.Error(w, "Cluster generation is disconnected", http.StatusGone)
		return
	}
	if entry.client == nil {
		http.Error(w, "Unable to load selected kubeconfig", http.StatusBadGateway)
		return
	}

	operation := cluster.MetricsOperation(query.Get("operation"))
	timeout := 12 * time.Second
	if operation == cluster.ResourceQuotas {
		timeout = 20 * time.Second
	}
	// The history sampler uses a shorter deadline than table readers.
	if query.Get("history") == "true" && operation == cluster.PodMetrics {
		timeout = 20 * time.Second
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(timeout + 2*time.Second))
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	stop := context.AfterFunc(entry.lifetime, cancel)
	defer stop()
	defer cancel()
	if entry.lifetime.Err() != nil {
		cancel()
	}

	data, err := entry.client.Metrics(ctx, operation, query.Get("namespace"), query.Get("node"))
	switch {
	case ctx.Err() != nil:
		http.Error(w, "Metrics request timed out", http.StatusRequestTimeout)
	case apierrors.IsForbidden(err):
		http.Error(w, "Metrics access forbidden", http.StatusForbidden)
	case apierrors.IsUnauthorized(err):
		http.Error(w, "Metrics authentication required", http.StatusUnauthorized)
	case apierrors.IsNotFound(err):
		http.Error(w, "Metrics endpoint not found", http.StatusNotFound)
	case errors.Is(err, cluster.ErrInvalidMetricsTarget):
		http.Error(w, "Invalid metrics target", http.StatusBadRequest)
	case errors.Is(err, cluster.ErrListTooLarge):
		http.Error(w, "Metrics response exceeds its size limit", http.StatusRequestEntityTooLarge)
	case err != nil:
		http.Error(w, "Metrics request failed", http.StatusBadGateway)
	default:
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(data)
	}
}
