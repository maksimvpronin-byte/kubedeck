package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	auth "k8s.io/api/authorization/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"kubedeck/cluster-go/internal/cluster"
	"kubedeck/cluster-go/internal/podexec"
)

func (registry *clusterRegistry) accessOrExec(w http.ResponseWriter, r *http.Request) {
	registry.mu.Lock()
	entry, ok := registry.clients[r.URL.Query().Get("generation")]
	registry.mu.Unlock()
	if !ok || entry.client == nil || entry.lifetime.Err() != nil {
		http.Error(w, "Cluster unavailable", 410)
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	stop := context.AfterFunc(entry.lifetime, cancel)
	defer stop()
	execute := r.URL.Path == "/pod-exec"
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(80 * time.Second))
	var attrs auth.ResourceAttributes
	var in podexec.Request
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	decoder.DisallowUnknownFields()
	if execute {
		if decoder.Decode(&in) != nil || in.Namespace == "" || in.Name == "" || strings.TrimSpace(in.Command) == "" || len(in.Command) > 16000 || (in.Shell != "sh" && in.Shell != "bash" && in.Shell != "ash") {
			http.Error(w, "Invalid exec request", 400)
			return
		}
		attrs = auth.ResourceAttributes{Verb: "create", Resource: "pods", Subresource: "exec", Namespace: in.Namespace}
	} else if decoder.Decode(&attrs) != nil || attrs.Verb == "" || attrs.Resource == "" {
		http.Error(w, "Invalid review", 400)
		return
	}
	review, done := context.WithTimeout(ctx, 15*time.Second)
	allowed, err := entry.client.CanI(entry.lifetime, review, attrs)
	done()
	if err != nil {
		writeExecError(w, err, false)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if !execute {
		_ = json.NewEncoder(w).Encode(map[string]bool{"allowed": allowed})
		return
	}
	if !allowed {
		http.Error(w, "Access review denied", 412)
		return
	}
	if ctx.Err() != nil || entry.lifetime.Err() != nil {
		return
	}
	execution, finish := context.WithTimeout(ctx, 60*time.Second)
	defer finish()
	result, err := entry.client.Exec(execution, in)
	if errors.Is(err, cluster.ErrReplacedPod) {
		http.Error(w, "Pod identity changed", 409)
		return
	}
	if err != nil {
		if execution.Err() != nil && !errors.Is(err, podexec.ErrLimit) {
			err = execution.Err()
		}
		writeExecError(w, err, true)
		return
	}
	_ = json.NewEncoder(w).Encode(result)
}

func writeExecError(w http.ResponseWriter, err error, executed bool) {
	switch {
	case apierrors.IsForbidden(err):
		http.Error(w, "Forbidden", 403)
	case apierrors.IsUnauthorized(err):
		http.Error(w, "Unauthorized", 401)
	case apierrors.IsNotFound(err):
		http.Error(w, "Not found", 404)
	case errors.Is(err, podexec.ErrLimit):
		http.Error(w, "Output limit exceeded", 413)
	case errors.Is(err, context.DeadlineExceeded):
		http.Error(w, "Timed out", 408)
	case !executed:
		http.Error(w, "Access review failed", 503)
	case apierrors.IsInternalError(err):
		http.Error(w, "Remote execution failed", 422)
	default:
		http.Error(w, "Execution outcome unknown", 502)
	}
}
