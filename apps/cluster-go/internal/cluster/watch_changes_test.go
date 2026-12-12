package cluster

import (
	"encoding/json"
	"strings"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/watch"
)

func TestPodChanges(t *testing.T) {
	w := &ObjectWatch{synced: true, items: map[string]json.RawMessage{}, definition: metav1.APIResource{Kind: "Pod"}, gvr: schema.GroupVersionResource{Version: "v1", Resource: "pods"}}
	w.journal.reset()
	send := func(kind watch.EventType, ns, uid string) {
		t.Helper()
		obj := &unstructured.Unstructured{Object: map[string]any{"metadata": map[string]any{"name": "web", "namespace": ns, "uid": uid, "resourceVersion": "opaque/" + uid}}}
		if err := w.apply(watch.Event{Type: kind, Object: obj}, func(WatchNotice) error { return nil }); err != nil {
			t.Fatal(err)
		}
	}
	send(watch.Added, "a", "old")
	send(watch.Added, "b", "other")
	full, _ := w.SnapshotSince("", "")
	if len(full.Items) != 2 || full.BaseRevision != "" {
		t.Fatal(full)
	}
	send(watch.Bookmark, "", "bookmark")
	empty, _ := w.SnapshotSince("", full.Revision)
	if empty.Revision != full.Revision || empty.Items == nil || len(empty.Items) != 0 || empty.Metadata.ResourceVersion != "opaque/bookmark" {
		t.Fatal(empty)
	}
	send(watch.Deleted, "a", "old")
	send(watch.Added, "a", "new")
	send(watch.Modified, "a", "new")
	send(watch.Deleted, "a", "old")
	send(watch.Deleted, "b", "other")
	diff, _ := w.SnapshotSince("", full.Revision)
	if diff.BaseRevision != full.Revision || len(diff.Items) != 1 || !strings.Contains(string(diff.Items[0]), `"uid":"new"`) || len(diff.Removed) != 1 || diff.Removed[0] != "b/web" {
		t.Fatal(diff)
	}
	scoped, _ := w.SnapshotSince("a", full.Revision)
	if len(scoped.Items) != 1 || len(scoped.Removed) != 0 {
		t.Fatal(scoped)
	}
	checkFull := func(since string) {
		t.Helper()
		got, ok := w.SnapshotSince("", since)
		if !ok || got.BaseRevision != "" || len(got.Items) != 1 {
			t.Fatal(got)
		}
	}
	checkFull("invalid")
	checkFull("9999")
	w.setUnsynced()
	if _, ok := w.SnapshotSince("", diff.Revision); ok {
		t.Fatal("unsynced snapshot")
	}
	w.journal.reset()
	w.synced = true
	checkFull(diff.Revision)
	for _, key := range []string{"a/web", strings.Repeat("x", maxKeyBytes+1)} {
		before, _ := w.SnapshotSince("", "")
		for i := 0; i <= maxChanges; i++ {
			w.recordChange(key)
		}
		checkFull(before.Revision)
	}
	before, _ := w.SnapshotSince("", "")
	w.items["a/web"] = json.RawMessage(strings.Repeat(" ", maxDeltaBytes) + "{}")
	w.recordChange("a/web")
	checkFull(before.Revision)
}

func TestWatchChangeScope(t *testing.T) {
	for _, tc := range []struct {
		group, resource string
		enabled         bool
	}{
		{"", "pods", true}, {"", "services", true}, {"", "nodes", true}, {"apps", "deployments", true},
		{"", "secrets", false}, {"", "configmaps", false}, {"other.example", "deployments", false}, {"apps", "statefulsets", false},
	} {
		w := ObjectWatch{synced: true, gvr: schema.GroupVersionResource{Group: tc.group, Resource: tc.resource, Version: "v1"}}
		w.journal.reset()
		w.recordChange("shop/key")
		got, _ := w.SnapshotSince("", "1")
		if (got.BaseRevision != "") != tc.enabled || (len(w.journal.keys) > 0) != tc.enabled {
			t.Errorf("%s unexpected journal state", tc.resource)
		}
		w.compact = true
		if w.supportsChanges() {
			t.Errorf("%s compact projection should not retain a journal", tc.resource)
		}
	}
}
