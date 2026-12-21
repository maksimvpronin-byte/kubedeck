package cluster

import (
	"encoding/json"
	"os"
	"reflect"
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

// The Gateway tests render the same inputs and compare every serialized row
// field. Here we verify that the journal preserves their complete payloads.
func TestPodRowFixturesThroughJournal(t *testing.T) {
	data, err := os.ReadFile("../../../desktop/tests/fixtures/pod-rows.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Input json.RawMessage
		Row   struct{ UID string }
	}
	if err = json.Unmarshal(data, &cases); err != nil || len(cases) != 2 {
		t.Fatalf("invalid fixtures: %v", err)
	}
	w := &ObjectWatch{synced: true, items: map[string]json.RawMessage{}, definition: metav1.APIResource{Kind: "Pod"}, gvr: schema.GroupVersionResource{Version: "v1", Resource: "pods"}}
	w.journal.reset()
	initial, _ := w.SnapshotSince("", "")
	since := initial.Revision
	for _, event := range []struct {
		kind  watch.EventType
		index int
	}{{watch.Added, 0}, {watch.Deleted, 0}, {watch.Added, 1}, {watch.Deleted, 0}} {
		var pod unstructured.Unstructured
		if err = json.Unmarshal(cases[event.index].Input, &pod); err != nil {
			t.Fatal(err)
		}
		if err = w.apply(watch.Event{Type: event.kind, Object: &pod}, func(WatchNotice) error { return nil }); err != nil {
			t.Fatal(err)
		}
		delta, ok := w.SnapshotSince("blue", since)
		if !ok || delta.BaseRevision != since {
			t.Fatal(delta)
		}
		if event.kind == watch.Added {
			var actual unstructured.Unstructured
			if len(delta.Items) != 1 || json.Unmarshal(delta.Items[0], &actual) != nil || !reflect.DeepEqual(actual.Object, pod.Object) || string(actual.GetUID()) != cases[event.index].Row.UID {
				t.Fatalf("wrong Pod projection: %s", delta.Items)
			}
		} else if len(delta.Items) != 0 || (delta.Revision != since && !reflect.DeepEqual(delta.Removed, []string{"blue/api"})) {
			t.Fatal(delta)
		}
		since = delta.Revision
	}
	full, _ := w.SnapshotSince("blue", "")
	if len(full.Items) != 1 || !strings.Contains(string(full.Items[0]), `"uid":"new"`) {
		t.Fatal(full)
	}
}

func TestPanelPodSnapshotBudget(t *testing.T) {
	for _, tc := range []struct {
		resource string
		compact  bool
		want     int
	}{
		{"pods", false, 1024 + 5 + 1}, {"pods", true, 0}, {"secrets", false, 0}, {"services", false, 1030},
	} {
		w := &ObjectWatch{synced: true, compact: tc.compact, size: 5, items: map[string]json.RawMessage{"ns/a": json.RawMessage(`"pod"`)}, gvr: schema.GroupVersionResource{Version: "v1", Resource: tc.resource}}
		w.journal.reset()
		full, _ := w.SnapshotSince("", "")
		delta, _ := w.SnapshotSince("", full.Revision)
		if full.TableSnapshotBytes != tc.want || delta.TableSnapshotBytes != tc.want {
			t.Fatal(tc, full, delta)
		}
	}
}

func TestJournalPayloadBudget(t *testing.T) {
	w := &ObjectWatch{gvr: schema.GroupVersionResource{Version: "v1", Resource: "pods"}}
	for _, keyBytes := range []int{13, 14, 256, 300} {
		w.journal.reset()
		key := strings.Repeat("x", keyBytes)
		count := min(maxChanges, maxKeyBytes/keyBytes)
		for range count {
			w.recordChange(key)
		}
		if len(w.journal.keys) != count || w.journal.bytes != count*keyBytes {
			t.Fatal("incorrect journal size")
		}
		t.Logf("%d touches, %d key bytes, %d allocated string slots", count, w.journal.bytes, cap(w.journal.keys))
		w.recordChange(key)
		if w.journal.keys != nil || w.journal.bytes != 0 {
			t.Fatal("journal retained keys on overflow")
		}
	}
}

func TestCompactWatchRejectsStaleDeletion(t *testing.T) {
	w := &ObjectWatch{compact: true, synced: true, items: map[string]json.RawMessage{}, definition: metav1.APIResource{Kind: "Pod"}, gvr: schema.GroupVersionResource{Version: "v1", Resource: "pods"}}
	for _, step := range []struct {
		kind  watch.EventType
		uid   string
		count int
	}{{watch.Added, "new", 1}, {watch.Deleted, "old", 1}, {watch.Deleted, "new", 0}} {
		obj := &unstructured.Unstructured{Object: map[string]any{"metadata": map[string]any{"name": "web", "namespace": "a", "uid": step.uid}}}
		if err := w.apply(watch.Event{Type: step.kind, Object: obj}, func(WatchNotice) error { return nil }); err != nil {
			t.Fatal(err)
		}
		if len(w.items) != step.count {
			t.Fatalf("%s %s left %d items", step.kind, step.uid, len(w.items))
		}
	}
}
