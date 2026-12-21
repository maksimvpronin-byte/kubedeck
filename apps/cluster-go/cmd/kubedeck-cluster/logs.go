package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"kubedeck/cluster-go/internal/cluster"
	"kubedeck/cluster-go/internal/podlogs"
)

func (registry *clusterRegistry) finiteLogs(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	namespace, name := q.Get("namespace"), q.Get("name")
	targets := r.URL.Path == "/deployment-log-targets"
	tail, parseErr := strconv.ParseInt(q.Get("tail"), 10, 64)
	if namespace == "" || name == "" || (!targets && (parseErr != nil || tail < -1 || tail == 0 || tail > 5000)) {
		http.Error(w, "Invalid log request", 400)
		return
	}
	registry.mu.Lock()
	entry, ok := registry.clients[q.Get("generation")]
	registry.mu.Unlock()
	if !ok || entry.lifetime.Err() != nil {
		http.Error(w, "Cluster disconnected", 410)
		return
	}
	if entry.client == nil {
		http.Error(w, "Invalid cluster", 502)
		return
	}
	timeout := 35 * time.Second
	if targets || tail == -1 {
		timeout = 60 * time.Second
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(timeout + 2*time.Second))
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	stop := context.AfterFunc(entry.lifetime, cancel)
	defer stop()
	var data []byte
	var err error
	if targets {
		var pods *cluster.ObjectList
		pods, err = entry.client.DeploymentLogTargets(ctx, namespace, name, q.Get("uid"))
		if err == nil {
			data, err = json.Marshal(pods)
		}
	} else {
		data, err = entry.client.GetPodLogs(ctx, namespace, podlogs.Options{
			Pod: name, Container: q.Get("container"), Tail: tail, Previous: q.Get("previous") == "true", Timestamps: q.Get("timestamps") == "true", Prefix: q.Get("prefix") == "true", AllContainers: q.Get("allContainers") == "true",
		})
	}
	switch {
	case ctx.Err() != nil || errors.Is(err, context.DeadlineExceeded):
		http.Error(w, "Log request timed out", 408)
	case apierrors.IsForbidden(err):
		http.Error(w, "Forbidden", 403)
	case apierrors.IsUnauthorized(err):
		http.Error(w, "Unauthorized", 401)
	case apierrors.IsNotFound(err):
		http.Error(w, "Not found", 404)
	case errors.Is(err, cluster.ErrDeploymentReplaced):
		http.Error(w, "Deployment was replaced", 409)
	case errors.Is(err, cluster.ErrSelectorMissing):
		http.Error(w, "Missing selector", 422)
	case errors.Is(err, podlogs.ErrTooLarge) || errors.Is(err, cluster.ErrListTooLarge):
		http.Error(w, "Output too large", 413)
	case err != nil:
		http.Error(w, "Log request failed", 502)
	default:
		if targets {
			w.Header().Set("Content-Type", "application/json")
		} else {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		}
		_, _ = w.Write(data)
	}
}
