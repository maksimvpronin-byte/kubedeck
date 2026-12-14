package main

import (
	"bufio"
	"context"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"time"
)

const protocolVersion = 1

var helperVersion = "dev"

type handshake struct {
	Version         string   `json:"version"`
	Port            int      `json:"port"`
	ProtocolVersion int      `json:"protocolVersion"`
	Capabilities    []string `json:"capabilities"`
}

func main() {
	if err := run(os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(stdin io.Reader, stdout io.Writer) error {
	input := bufio.NewReaderSize(stdin, 128)
	line, err := input.ReadSlice('\n')
	if err != nil || len(line) != 65 {
		return errors.New("invalid startup token")
	}
	token := string(line[:64])
	if _, err := hex.DecodeString(token); err != nil {
		return errors.New("invalid startup token")
	}

	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return fmt.Errorf("listen on loopback: %w", err)
	}
	defer listener.Close()

	lifetime, stopRequests := context.WithCancel(context.Background())
	defer stopRequests()
	clusters := newClusterRegistry()
	server := &http.Server{
		BaseContext:       func(net.Listener) context.Context { return lifetime },
		WriteTimeout:      10 * time.Second,
		ReadHeaderTimeout: 3 * time.Second,
		IdleTimeout:       30 * time.Second,
		MaxHeaderBytes:    8 << 10,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+token)) != 1 {
				http.Error(w, "Unauthorized", http.StatusUnauthorized)
				return
			}
			switch {
			case r.Method == "GET" && (r.URL.Path == "/terminal" || r.URL.Path == "/forward"):
				clusters.session(w, r)
			case r.Method == "POST" && (r.URL.Path == "/node-scheduling" || r.URL.Path == "/read" || r.URL.Path == "/secret" || r.URL.Path == "/write" || r.URL.Path == "/bulk-plan"):
				clusters.operation(w, r)
			case r.Method == http.MethodGet && r.URL.Path == "/health":
				w.WriteHeader(http.StatusNoContent)
			case r.Method == http.MethodGet && r.URL.Path == "/stream-probe":
				streamProbe(w, r)
			case r.Method == http.MethodPost && (r.URL.Path == "/can-i" || r.URL.Path == "/pod-exec"):
				clusters.accessOrExec(w, r)
			case r.Method == http.MethodPost && r.URL.Path == "/clusters":
				clusters.register(w, r)
			case r.Method == http.MethodGet && r.URL.Path == "/namespaces":
				clusters.namespaces(w, r)
			case r.Method == http.MethodGet && (r.URL.Path == "/pod-logs-once" || r.URL.Path == "/deployment-log-targets"):
				clusters.finiteLogs(w, r)
			case r.Method == http.MethodGet && r.URL.Path == "/pod-logs":
				clusters.followPodLogs(w, r)
			case r.Method == http.MethodGet && r.URL.Path == "/discovery":
				clusters.discover(w, r)
			case r.Method == http.MethodGet && r.URL.Path == "/objects":
				clusters.listObjects(w, r)
			case r.Method == http.MethodGet && r.URL.Path == "/watch":
				clusters.watchObjects(w, r)
			case r.Method == http.MethodGet && r.URL.Path == "/watch-snapshot":
				clusters.watchSnapshot(w, r)
			case r.Method == http.MethodGet && r.URL.Path == "/object-details":
				clusters.objectDetails(w, r)
			case r.Method == http.MethodPost && r.URL.Path == "/kubectl-detail":
				clusters.kubectlDetail(w, r)
			case r.Method == http.MethodGet && r.URL.Path == "/metrics":
				clusters.metrics(w, r)
			default:
				http.NotFound(w, r)
			}
		}),
	}
	if err := json.NewEncoder(stdout).Encode(handshake{
		Version:         helperVersion,
		Port:            listener.Addr().(*net.TCPAddr).Port,
		ProtocolVersion: protocolVersion,
		Capabilities:    []string{"Health", "StreamProbe", "RegisterCluster", "ListNamespaces", "FollowPodLogs", "DiscoverResources", "ListObjects", "WatchObjects", "ObjectDetails", "KubectlDetail", "ReadMetrics", "PanelObjects", "GetPodLogs", "DeploymentLogTargets", "CanI", "PodExec", "PodTerminal", "PortForward", "Secret", "Write", "BulkPlan", "CliRead", "NodeScheduling"},
	}); err != nil {
		return errors.New("write handshake")
	}

	parentClosed := make(chan struct{})
	go func() {
		_, _ = io.Copy(io.Discard, input)
		close(parentClosed)
	}()

	served := make(chan error, 1)
	go func() { served <- server.Serve(listener) }()
	select {
	case err := <-served:
		return err
	case <-parentClosed:
		stopRequests()
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if err := server.Shutdown(ctx); err != nil {
			return server.Close()
		}
		return nil
	}
}

// streamProbe exercises the private transport with a fixed, bounded response.
func streamProbe(w http.ResponseWriter, r *http.Request) {
	mode := r.URL.Query().Get("mode")
	if mode != "finite" && mode != "before-first" && mode != "idle" && mode != "bulk" {
		http.Error(w, "Invalid probe mode", http.StatusBadRequest)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	flush := http.NewResponseController(w).Flush
	if mode == "before-first" {
		if flush() == nil {
			<-ctx.Done()
		}
		return
	}

	if mode == "bulk" {
		// Reuse a single block so the probe can exceed socket buffers without
		// allocating the entire response. HTTP writes pause under backpressure.
		var block [32 << 10]byte
		for range 256 {
			if ctx.Err() != nil {
				return
			}
			if _, err := w.Write(block[:]); err != nil {
				return
			}
		}
		return
	}

	// End the first write in the middle of both a line and a UTF-8 character.
	if _, err := io.WriteString(w, "first\npart \xe2"); err != nil || flush() != nil {
		return
	}
	if mode == "idle" {
		<-ctx.Done()
		return
	}
	_, _ = io.WriteString(w, "\x82\xac\nlast")
}
