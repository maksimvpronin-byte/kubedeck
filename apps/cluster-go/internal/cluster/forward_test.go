package cluster

import (
	"context"
	"fmt"
	"io"
	"k8s.io/apimachinery/pkg/util/httpstream"
	"k8s.io/apimachinery/pkg/util/httpstream/spdy"
	typed "k8s.io/client-go/kubernetes/typed/core/v1"
	"k8s.io/client-go/rest"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestForwardService(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/namespaces/shop/services/web":
			fmt.Fprint(w, `{"kind":"Service","apiVersion":"v1","metadata":{"uid":"svc-1"},"spec":{"selector":{"app":"web"},"ports":[{"port":80,"targetPort":"http"}]}}`)
		case "/api/v1/namespaces/shop/pods":
			if r.URL.Query().Get("labelSelector") != "app=web" {
				t.Error("wrong selector")
			}
			fmt.Fprint(w, `{"kind":"PodList","apiVersion":"v1","items":[{"metadata":{"name":"bad"}},{"metadata":{"name":"good"},"spec":{"containers":[{"ports":[{"name":"http","containerPort":8080}]}]},"status":{"phase":"Running","conditions":[{"type":"Ready","status":"True"}]}}]}`)
		case "/api/v1/namespaces/shop/pods/good/portforward":
			if r.Method == "GET" {
				http.Error(w, "spdy only", 405)
				return
			}
			if _, err := httpstream.Handshake(r, w, []string{"portforward.k8s.io"}); err != nil {
				t.Error(err)
				return
			}
			c := spdy.NewResponseUpgrader().UpgradeResponse(w, r, func(s httpstream.Stream, ready <-chan struct{}) error {
				if s.Headers().Get("port") != "8080" {
					t.Error("wrong port")
				}
				if s.Headers().Get("streamType") == "data" {
					go func() { <-ready; io.Copy(s, s); s.Close() }()
				}
				return nil
			})
			if c != nil {
				<-c.CloseChan()
			}
		default:
			t.Error(r.URL)
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	cfg := &rest.Config{Host: server.URL}
	core, err := typed.NewForConfig(cfg)
	if err != nil {
		t.Fatal(err)
	}
	c := Client{config: cfg, core: core}
	var addr string
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	ready := make(chan uint16)
	done := make(chan error, 1)
	target := Forward{Resource: "service", Name: "web", Namespace: "shop", UID: "old", RemotePort: 80}
	if _, _, err := c.destination(ctx, target); err == nil {
		t.Fatal("accepted replacement Service")
	}
	target.UID = "svc-1"
	go func() { done <- c.Forward(ctx, target, ready) }()
	select {
	case port := <-ready:
		addr = fmt.Sprintf("127.0.0.1:%d", port)
	case err := <-done:
		t.Fatal(err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	for i := 0; i < 2; i++ {
		conn, err := net.DialTimeout("tcp", addr, time.Second)
		if err != nil {
			t.Fatal(err)
		}
		conn.SetDeadline(time.Now().Add(time.Second))
		conn.Write([]byte("ping"))
		b := make([]byte, 4)
		_, err = io.ReadFull(conn, b)
		conn.Close()
		if err != nil || string(b) != "ping" {
			t.Fatal(err, string(b))
		}
	}
	cancel()
	<-done
	l, err := net.Listen("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	l.Close()
}
