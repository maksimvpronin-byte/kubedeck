package main

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"kubedeck/cluster-go/internal/kubectl"
)

func (registry *clusterRegistry) kubectlDetail(w http.ResponseWriter, r *http.Request) {
	var detail kubectl.Detail
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10)).Decode(&detail); err != nil {
		http.Error(w, "Invalid kubectl detail parameters", http.StatusBadRequest)
		return
	}
	registry.mu.Lock()
	entry, exists := registry.clients[r.URL.Query().Get("generation")]
	registry.mu.Unlock()
	if !exists || entry.lifetime.Err() != nil || !entry.current() {
		http.Error(w, "Cluster generation is disconnected", http.StatusGone)
		return
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(34 * time.Second))
	ctx, cancel := context.WithCancel(r.Context())
	stop := context.AfterFunc(entry.lifetime, cancel)
	defer stop()
	defer cancel()
	if entry.lifetime.Err() != nil {
		cancel()
	}

	body, failure := kubectl.RunDetail(ctx, entry.kubeconfig, detail)
	if failure != nil {
		w.Header().Set("X-KubeDeck-Error-Code", failure.Code)
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusBadGateway)
		const limit = 12_000
		if len(failure.Stderr) > limit {
			failure.Stderr = failure.Stderr[:limit]
		}
		_, _ = w.Write([]byte(failure.Stderr))
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = w.Write(body)
}
