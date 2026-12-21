package main

import (
	"context"
	"encoding/json"
	"k8s.io/apimachinery/pkg/util/validation"
	"kubedeck/cluster-go/internal/cluster"
	"kubedeck/cluster-go/internal/kubectl"
	"net/http"
	"time"
)

func (registry *clusterRegistry) operation(w http.ResponseWriter, r *http.Request) {
	registry.mu.Lock()
	entry, ok := registry.clients[r.URL.Query().Get("generation")]
	registry.mu.Unlock()
	if !ok || entry.lifetime.Err() != nil || !entry.current() {
		http.Error(w, "Unavailable", 503)
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	stop := context.AfterFunc(entry.lifetime, cancel)
	defer stop()
	w.Header().Set("Content-Type", "application/json")
	if r.URL.Path == "/node-scheduling" {
		var input struct{ Name, Action, UID string }
		if entry.client == nil || entry.lifetime.Err() != nil || !entry.current() {
			w.WriteHeader(503)
			return
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&input) != nil || len(validation.IsDNS1123Subdomain(input.Name)) != 0 || (input.Action != "cordon" && input.Action != "uncordon") {
			w.WriteHeader(400)
			return
		}
		ctx, done := context.WithTimeout(ctx, 30*time.Second)
		defer done()
		_ = json.NewEncoder(w).Encode(entry.client.SetUnschedulable(ctx, input.Name, input.UID, input.Action == "cordon"))
		return
	}
	if r.URL.Path == "/bulk-plan" {
		var plan kubectl.BulkPlan
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20)).Decode(&plan) != nil {
			w.WriteHeader(400)
			return
		}
		groups := plan.Groups()
		if groups == nil {
			w.WriteHeader(400)
			return
		}
		_ = json.NewEncoder(w).Encode(groups)
		return
	}
	if r.URL.Path == "/read" {
		var in kubectl.Read
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10)).Decode(&in) != nil {
			w.WriteHeader(400)
			return
		}
		in.Serve(ctx, w, entry.kubeconfig)
		return
	}
	if r.URL.Path == "/secret" {
		if entry.client == nil {
			w.WriteHeader(502)
			return
		}
		var input cluster.SecretRequest
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&input) != nil {
			w.WriteHeader(400)
			return
		}
		_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(65 * time.Second))
		ctx, done := context.WithTimeout(ctx, 60*time.Second)
		defer done()
		body, status := entry.client.Secret(ctx, input)
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(body)
		return
	}
	runWrite(ctx, w, r, entry)
}

func runWrite(ctx context.Context, w http.ResponseWriter, r *http.Request, entry registeredCluster) {
	var input kubectl.Write
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<20)).Decode(&input) != nil {
		w.WriteHeader(400)
		return
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(335 * time.Second))
	if !entry.current() {
		w.WriteHeader(409)
		return
	}
	_ = json.NewEncoder(w).Encode(kubectl.RunWrite(ctx, entry.kubeconfig, input))
}
