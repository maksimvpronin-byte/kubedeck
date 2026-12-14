package cluster

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"k8s.io/client-go/dynamic"
	core "k8s.io/client-go/kubernetes/typed/core/v1"
	"k8s.io/client-go/rest"
	"sigs.k8s.io/yaml"
)

func directTestClient(t *testing.T, handler http.HandlerFunc) *Client {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	cfg := &rest.Config{Host: server.URL}
	return &Client{core: core.NewForConfigOrDie(cfg), objects: dynamic.NewForConfigOrDie(cfg), namespace: "default"}
}

func TestObjectYAMLFields(t *testing.T) {
	c := directTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/namespaces/default/configmaps/demo" || r.Method != "GET" {
			t.Errorf("unexpected request %s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"apiVersion":"v1","kind":"ConfigMap","metadata":{"name":"demo","resourceVersion":"001","managedFields":[{"manager":"other"}]},"data":{"zero":"0","flag":"false","lines":"one\ntwo\n"},"extension":{"n":9007199254740993,"flag":false,"empty":null}}`)
	})
	raw, err := c.ObjectYAML(t.Context(), t.Context(), "configmaps", "_cluster", "demo")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "managedFields") {
		t.Fatal("managed fields leaked")
	}
	data, err := yaml.YAMLToJSON(raw)
	if err != nil {
		t.Fatal(err)
	}
	var result struct {
		Metadata  struct{ ResourceVersion string }
		Data      map[string]string
		Extension struct {
			N     int64
			Flag  bool
			Empty json.RawMessage
		}
	}
	if err = json.Unmarshal(data, &result); err != nil {
		t.Fatal(err)
	}
	if result.Metadata.ResourceVersion != "001" || result.Extension.N != 9007199254740993 || string(result.Extension.Empty) != "null" || result.Data["zero"] != "0" || result.Data["flag"] != "false" || result.Data["lines"] != "one\ntwo\n" {
		t.Fatal("YAML field loss")
	}
}

func TestObjectYAMLRejectsOversize(t *testing.T) {
	c := directTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"kind":"ConfigMap","apiVersion":"v1","metadata":{"name":"demo"},"data":{"key":"%s"}}`, strings.Repeat("x", 16<<20))
	})
	raw, err := c.ObjectYAML(t.Context(), t.Context(), "configmaps", "default", "demo")
	if !errors.Is(err, ErrListTooLarge) || raw != nil {
		t.Fatal("oversized YAML returned")
	}
}

func TestSchedulingNoWriteRetry(t *testing.T) {
	for _, tc := range []struct {
		status int
		code   string
		gets   int32
	}{{429, "TOO_MANY_REQUESTS", 1}, {503, "WRITE_OUTCOME_UNKNOWN", 2}, {409, "CONFLICT", 1}, {403, "FORBIDDEN", 1}} {
		t.Run(tc.code, func(t *testing.T) {
			var writes, reads atomic.Int32
			c := directTestClient(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/api/v1/nodes/worker" {
					t.Errorf("unexpected request %s", r.URL.Path)
				}
				w.Header().Set("Content-Type", "application/json")
				if r.Method == "GET" {
					n := reads.Add(1)
					fmt.Fprintf(w, `{"kind":"Node","apiVersion":"v1","metadata":{"name":"worker","uid":"node-%d","resourceVersion":"v1"}}`, n)
					return
				}
				if r.Method != "PATCH" {
					t.Errorf("unexpected method %s", r.Method)
				}
				writes.Add(1)
				w.Header().Set("Retry-After", "1")
				w.WriteHeader(tc.status)
				fmt.Fprintf(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","code":%d}`, tc.status)
			})
			got := c.SetUnschedulable(context.Background(), "worker", true)
			if got.Code != tc.code || writes.Load() != 1 || reads.Load() != tc.gets || got.Observed != nil {
				t.Fatal(got, writes.Load(), reads.Load())
			}
		})
	}
}
