package cluster

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/watch"
)

type WatchNotice struct {
	Type      string `json:"type"`
	Namespace string `json:"namespace,omitempty"`
	Name      string `json:"name,omitempty"`
	Code      string `json:"code,omitempty"`
}

type ObjectWatch struct {
	client     *Client
	gvr        schema.GroupVersionResource
	definition metav1.APIResource
	namespace  string
	compact    bool

	mu     sync.RWMutex
	synced bool
	rv     string
	size   int
	items  map[string]json.RawMessage
}

func (c *Client) StartWatch(owner, ctx context.Context, resource, namespace string, compact bool) (*ObjectWatch, error) {
	catalog, _, err := c.getCatalog(owner, ctx)
	if err != nil {
		return nil, err
	}
	gvr, definition, err := catalog.resolve(resource, "watch")
	if err != nil {
		return nil, err
	}
	w := &ObjectWatch{client: c, gvr: gvr, definition: definition, namespace: namespace, compact: compact}
	if err := w.relist(ctx); err != nil {
		return nil, err
	}
	return w, nil
}

func (w *ObjectWatch) Snapshot(namespace string) (*ObjectList, bool) {
	w.mu.RLock()
	defer w.mu.RUnlock()
	if !w.synced {
		return nil, false
	}
	keys := make([]string, 0, len(w.items))
	for key := range w.items {
		if namespace == "" || strings.HasPrefix(key, namespace+"/") {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	items := make([]json.RawMessage, 0, len(keys))
	for _, key := range keys {
		items = append(items, w.items[key])
	}
	return &ObjectList{
		Items: items, Kind: w.definition.Kind + "List",
		APIVersion: w.gvr.GroupVersion().String(), Metadata: metav1.ListMeta{ResourceVersion: w.rv},
	}, true
}

func (w *ObjectWatch) setUnsynced() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.synced = false
}

func (w *ObjectWatch) relist(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 55*time.Second)
	defer cancel()
	list, err := w.client.listAllPages(ctx, w.gvr, w.definition, w.namespace, "", maxListBytes)
	if err != nil {
		return err
	}
	if list.Metadata.ResourceVersion == "" {
		return errors.New("watch LIST has no resourceVersion")
	}
	items := make(map[string]json.RawMessage, len(list.Items))
	size := 0
	for _, data := range list.Items {
		var item unstructured.Unstructured
		if err := json.Unmarshal(data, &item); err != nil {
			return err
		}
		key, projected, err := w.project(item)
		if err != nil {
			return err
		}
		items[key] = projected
		size += len(projected)
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	w.items, w.rv, w.size, w.synced = items, list.Metadata.ResourceVersion, size, true
	return nil
}

func (w *ObjectWatch) project(item unstructured.Unstructured) (string, json.RawMessage, error) {
	key := item.GetNamespace() + "/" + item.GetName()
	item.SetManagedFields(nil)
	if item.GetKind() == "" {
		item.SetKind(w.definition.Kind)
	}
	if item.GetAPIVersion() == "" {
		item.SetAPIVersion(w.gvr.GroupVersion().String())
	}
	if w.gvr.Group == "" && w.gvr.Resource == "secrets" {
		item = secretListItem(item)
	} else if w.compact {
		item = compactWatchItem(item)
	}
	data, err := json.Marshal(item.Object)
	return key, data, err
}

func compactWatchItem(item unstructured.Unstructured) unstructured.Unstructured {
	metadata, _, _ := unstructured.NestedMap(item.Object, "metadata")
	selected := make(map[string]any)
	for _, field := range []string{"uid", "name", "namespace", "creationTimestamp", "deletionTimestamp", "generation", "labels", "ownerReferences", "resourceVersion"} {
		if value, ok := metadata[field]; ok {
			selected[field] = value
		}
	}
	status := make(map[string]any)
	if phase, exists, _ := unstructured.NestedFieldNoCopy(item.Object, "status", "phase"); exists {
		status["phase"] = phase
	}
	if conditions, found, _ := unstructured.NestedSlice(item.Object, "status", "conditions"); found && len(conditions) != 0 {
		status["conditions"] = conditions[len(conditions)-1:]
	}
	result := map[string]any{
		"apiVersion": item.GetAPIVersion(), "kind": item.GetKind(), "metadata": selected, "status": status,
	}
	if kind, found, _ := unstructured.NestedFieldNoCopy(item.Object, "spec", "type"); found {
		result["spec"] = map[string]any{"type": kind}
	}
	return unstructured.Unstructured{Object: result}
}

func (w *ObjectWatch) apply(event watch.Event, emit func(WatchNotice) error) error {
	if event.Type == watch.Error {
		return apierrors.FromObject(event.Object)
	}
	item, ok := event.Object.(*unstructured.Unstructured)
	if !ok {
		return errors.New("invalid Kubernetes watch event")
	}
	if event.Type != watch.Bookmark && event.Type != watch.Added && event.Type != watch.Modified && event.Type != watch.Deleted {
		return nil
	}

	err := func() error {
		w.mu.Lock()
		defer w.mu.Unlock()
		if rv := item.GetResourceVersion(); rv != "" {
			w.rv = rv
		}
		if event.Type == watch.Bookmark {
			return nil
		}
		key := item.GetNamespace() + "/" + item.GetName()
		w.size -= len(w.items[key])
		if event.Type == watch.Deleted {
			delete(w.items, key)
			return nil
		}
		_, data, err := w.project(*item)
		if err != nil {
			return err
		}
		w.size += len(data)
		if w.size > maxListBytes {
			return ErrListTooLarge
		}
		w.items[key] = data
		return nil
	}()
	if err != nil || event.Type == watch.Bookmark {
		return err
	}

	namespace := item.GetNamespace()
	if namespace == "" {
		namespace = "_cluster"
	}
	return emit(WatchNotice{Type: string(event.Type), Namespace: namespace, Name: item.GetName()})
}

func (w *ObjectWatch) Run(ctx context.Context, emit func(WatchNotice) error) error {
	defer w.setUnsynced()
	needList := false
	backoff := time.Second
	for ctx.Err() == nil {
		if needList {
			if err := w.relist(ctx); err != nil {
				if code := WatchErrorCode(err); code != "" {
					return err
				}
				if !waitWatchRetry(ctx, backoff) {
					break
				}
				backoff = min(backoff*2, 30*time.Second)
				continue
			}
			if err := emit(WatchNotice{Type: "RESYNC"}); err != nil {
				return err
			}
			needList = false
		}
		started := time.Now()
		err := w.consume(ctx, emit)
		if ctx.Err() != nil {
			break
		}
		switch {
		case WatchErrorCode(err) != "":
			return err
		case apierrors.IsResourceExpired(err) || apierrors.IsGone(err):
			w.setUnsynced()
			if emitErr := emit(WatchNotice{Type: "UNSYNCED"}); emitErr != nil {
				return emitErr
			}
			needList = true
			continue
		case err != nil:
			w.setUnsynced()
			if emitErr := emit(WatchNotice{Type: "UNSYNCED"}); emitErr != nil {
				return emitErr
			}
			needList = true
		case time.Since(started) >= time.Second:
			backoff = time.Second
			continue
		}
		if !waitWatchRetry(ctx, backoff) {
			break
		}
		backoff = min(backoff*2, 30*time.Second)
	}
	return ctx.Err()
}

type watchReadKey struct{}

type watchReadTransport struct {
	base http.RoundTripper
}

func (t watchReadTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	resp, err := t.base.RoundTrip(req)
	if err == nil && resp.Body != nil {
		if interrupted, ok := req.Context().Value(watchReadKey{}).(*atomic.Bool); ok {
			resp.Body = &watchReadBody{ReadCloser: resp.Body, interrupted: interrupted}
		}
	}
	return resp, err
}

type watchReadBody struct {
	io.ReadCloser
	interrupted *atomic.Bool
}

func (r *watchReadBody) Read(buf []byte) (int, error) {
	size, err := r.ReadCloser.Read(buf)
	if err != nil && !errors.Is(err, io.EOF) {
		r.interrupted.Store(true)
	}
	return size, err
}

func (w *ObjectWatch) consume(ctx context.Context, emit func(WatchNotice) error) error {
	w.mu.RLock()
	rv := w.rv
	w.mu.RUnlock()
	seconds := int64(290)
	var interrupted atomic.Bool
	ctx = context.WithValue(ctx, watchReadKey{}, &interrupted)
	stream, err := w.client.objectScope(w.gvr, w.definition, w.namespace).Watch(ctx, metav1.ListOptions{
		ResourceVersion: rv, AllowWatchBookmarks: true, TimeoutSeconds: &seconds,
	})
	if err != nil {
		return err
	}
	defer stream.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case event, open := <-stream.ResultChan():
			if !open {
				if interrupted.Load() {
					return io.ErrUnexpectedEOF
				}
				return nil
			}
			if err := w.apply(event, emit); err != nil {
				return err
			}
		}
	}
}

func WatchErrorCode(err error) string {
	switch {
	case apierrors.IsUnauthorized(err):
		return "UNAUTHORIZED"
	case apierrors.IsForbidden(err):
		return "FORBIDDEN"
	case apierrors.IsNotFound(err):
		return "NOT_FOUND"
	case errors.Is(err, ErrListTooLarge):
		return "OUTPUT_TOO_LARGE"
	default:
		return ""
	}
}

func waitWatchRetry(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}
