package cluster

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/rest"
)

func TestPodSearchProjectionAcrossPages(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/namespaces/shop/pods" {
			t.Errorf("path %s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		name, next := "web", "more"
		if r.URL.Query().Get("continue") == "more" {
			name, next = "worker", ""
		}
		fmt.Fprintf(w, `{"kind":"PodList","apiVersion":"v1","metadata":{"continue":%q},"items":[{
 "metadata":{"name":%q,"namespace":"shop","uid":"uid-%s","annotations":{"team":"operations"},"managedFields":[{"manager":"omit"}]},
 "spec":{"nodeName":"local","serviceAccountName":"frontend","volumes":[{"name":"omit"}],
 "containers":[{"name":"api","image":"image","env":[{"name":"omit"}],"ports":[{"containerPort":80,"hostIP":"omit"}],"resources":{"requests":{"cpu":"25m","custom":"omit"}}}],
 "initContainers":[{"name":"sidecar","restartPolicy":"Always","args":["omit"]}]},
 "status":{"phase":"Running","conditions":[{"message":"searchable"}]}
 }]}`, next, name, name)
	}))
	defer server.Close()
	objects, err := dynamic.NewForConfig(&rest.Config{Host: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	c := &Client{objects: objects}
	for _, panel := range []string{"search", "overview", "problems", "related"} {
		list, err := c.PanelObjects(t.Context(), t.Context(), panel, "pods", "shop", "")
		if err != nil || len(list.Items) != 2 {
			t.Fatalf("%s: %v %v", panel, list, err)
		}
		for i, item := range list.Items {
			data := string(item)
			if strings.Contains(data, "omit") != (panel != "search") {
				t.Fatalf("wrong projection for %s", panel)
			}
			for _, field := range []string{[]string{"web", "worker"}[i], "operations", "searchable", "Always", "25m", "containerPort", "frontend", "image", "local"} {
				if !strings.Contains(data, field) {
					t.Errorf("%s missing %s", panel, field)
				}
			}
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := c.PanelObjects(t.Context(), ctx, "search", "pods", "shop", ""); err == nil {
		t.Fatal("canceled search returned success")
	}
}

func TestSearchPodMissingFields(t *testing.T) {
	for _, raw := range []string{`{}`, `{"spec":{"containers":[null,{}]},"status":{"phase":"Pending"}}`} {
		var item map[string]any
		if err := json.Unmarshal([]byte(raw), &item); err != nil {
			t.Fatal(err)
		}
		projectSearchPod(item)
		got, err := json.Marshal(item)
		if err != nil || string(got) != raw {
			t.Fatalf("unexpected projection %s: %v", got, err)
		}
	}
}

// Compare decoding and encoding the same LIST item. Include decoding because
// projection consumes the page in place and each iteration needs its own map.
func BenchmarkSearchPod(b *testing.B) {
	raw := []byte(`{"apiVersion":"v1","kind":"Pod","metadata":{"uid":"p","name":"web","namespace":"shop","managedFields":[{"manager":"kubelet","fieldsV1":{"f:status":{"f:phase":{}}}}],"labels":{"app":"web"}},"spec":{"nodeName":"local","containers":[{"name":"web","image":"web:v1","env":[{"name":"MODE","value":"production"}],"resources":{"requests":{"cpu":"50m"}},"volumeMounts":[{"name":"settings","mountPath":"/etc/settings"}],"readinessProbe":{"httpGet":{"path":"/ready","port":8080}}}]},"status":{"phase":"Running"}}`)
	for _, mode := range []string{"full", "search"} {
		b.Run(mode, func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				var pod map[string]any
				if err := json.Unmarshal(raw, &pod); err != nil {
					b.Fatal(err)
				}
				if mode == "search" {
					projectSearchPod(pod)
				}
				if _, err := json.Marshal(pod); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
