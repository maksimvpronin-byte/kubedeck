package cluster

import (
	"encoding/json"
	"sort"
	"strconv"
	"strings"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

const (
	maxChanges    = 512
	maxKeyBytes   = 128 << 10
	maxDeltaBytes = 4 << 20
)

// Only retain keys. The current watch map owns the immutable JSON payloads.
type changeJournal struct {
	revision uint64
	keys     []string
	bytes    int
}

func (j *changeJournal) reset() {
	*j = changeJournal{revision: j.revision + 1}
}

func (w *ObjectWatch) supportsChanges() bool {
	if w.compact || w.gvr.Version != "v1" {
		return false
	}
	if w.gvr.Group == "apps" {
		return w.gvr.Resource == "deployments"
	}
	return w.gvr.Group == "" && (w.gvr.Resource == "pods" || w.gvr.Resource == "services" || w.gvr.Resource == "nodes")
}

func (w *ObjectWatch) recordChange(key string) {
	if !w.supportsChanges() {
		return
	}
	j := &w.journal
	if len(j.keys) >= maxChanges || j.bytes+len(key) > maxKeyBytes {
		j.reset()
		return
	}
	j.revision++
	j.keys = append(j.keys, key)
	j.bytes += len(key)
}

type WatchSnapshot struct {
	ObjectList
	// Only a full supported table watch can serve other readers. Include the
	// enclosing JSON allowance used by listProjectedPages, even for deltas.
	TableSnapshotBytes int      `json:"tableSnapshotBytes,omitempty"`
	Revision           string   `json:"revision,omitempty"`
	BaseRevision       string   `json:"baseRevision,omitempty"`
	Removed            []string `json:"removed,omitempty"`
}

func (w *ObjectWatch) SnapshotSince(namespace, since string) (*WatchSnapshot, bool) {
	w.mu.RLock()
	defer w.mu.RUnlock()
	if !w.synced {
		return nil, false
	}
	out := &WatchSnapshot{ObjectList: ObjectList{Kind: w.definition.Kind + "List", APIVersion: w.gvr.GroupVersion().String(), Metadata: metav1.ListMeta{ResourceVersion: w.rv}}}
	matches := func(key string) bool { return namespace == "" || strings.HasPrefix(key, namespace+"/") }
	if w.supportsChanges() {
		out.TableSnapshotBytes = 1024 + w.size + len(w.items)
	}
	var keys []string
	if w.supportsChanges() {
		j := &w.journal
		out.Revision = strconv.FormatUint(j.revision, 10)
		base, err := strconv.ParseUint(since, 10, 64)
		if err == nil && base <= j.revision && j.revision-base <= uint64(len(j.keys)) {
			seen := make(map[string]bool)
			size := 0
			for _, key := range j.keys[len(j.keys)-int(j.revision-base):] {
				if matches(key) && !seen[key] {
					seen[key] = true
					keys = append(keys, key)
					size += len(key) + len(w.items[key])
				}
			}
			if size <= maxDeltaBytes {
				out.BaseRevision = since
			}
		}
	}
	if out.BaseRevision == "" {
		keys = make([]string, 0, len(w.items))
		for key := range w.items {
			if matches(key) {
				keys = append(keys, key)
			}
		}
	}
	sort.Strings(keys)
	out.Items = make([]json.RawMessage, 0, len(keys))
	for _, key := range keys {
		if data, ok := w.items[key]; ok {
			out.Items = append(out.Items, data)
		} else {
			out.Removed = append(out.Removed, key)
		}
	}
	return out, true
}
