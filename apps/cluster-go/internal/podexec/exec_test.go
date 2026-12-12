package podexec

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"sync/atomic"
	"testing"
	"time"

	ws "github.com/gorilla/websocket"
	core "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/util/httpstream"
	"k8s.io/apimachinery/pkg/util/httpstream/spdy"
	protocol "k8s.io/apimachinery/pkg/util/remotecommand"
	"k8s.io/client-go/rest"
)

func TestUpgradeProxy(t *testing.T) {
	for _, mode := range []string{"ws", "spdy", "deny-get", "deny-post", "lost-status", "timeout", "timeout-spdy", "drop-spdy"} {
		t.Run(mode, func(t *testing.T) {
			var gets, posts atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == "GET" {
					if mode == "deny-get" {
						http.Error(w, "forbidden", 403)
						return
					}
					upgrader := ws.Upgrader{Subprotocols: []string{protocol.StreamProtocolV5Name}}
					c, err := upgrader.Upgrade(w, r, nil)
					if err != nil {
						t.Error(err)
						return
					}
					defer c.Close()
					if mode == "timeout" {
						_, _, _ = c.ReadMessage()
						return
					}
					c.WriteMessage(ws.BinaryMessage, []byte("\x01out"))
					c.WriteMessage(ws.BinaryMessage, []byte("\x02err"))
					if mode != "lost-status" {
						c.WriteMessage(ws.BinaryMessage, []byte("\x03"+`{"status":"Success"}`))
					}
					c.WriteMessage(ws.CloseMessage, ws.FormatCloseMessage(1000, ""))
					return
				}
				if mode == "timeout-spdy" {
					<-r.Context().Done()
					return
				}
				if mode == "deny-post" {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(403)
					w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403}`))
					return
				}
				_, err := httpstream.Handshake(r, w, []string{protocol.StreamProtocolV4Name})
				if err != nil {
					t.Error(err)
					return
				}
				streams := make(chan httpstream.Stream, 3)
				conn := spdy.NewResponseUpgrader().UpgradeResponse(w, r, func(s httpstream.Stream, ready <-chan struct{}) error {
					go func() { <-ready; streams <- s }()
					return nil
				})
				if conn == nil {
					return
				}
				defer conn.Close()
				for i := 0; i < 3; i++ {
					select {
					case s := <-streams:
						switch s.Headers().Get(core.StreamType) {
						case core.StreamTypeStdout:
							s.Write([]byte("out"))
						case core.StreamTypeStderr:
							s.Write([]byte("err"))
						case core.StreamTypeError:
							if mode != "drop-spdy" {
								s.Write([]byte(`{"status":"Success"}`))
							}
						}
						s.Close()
					case <-time.After(3 * time.Second):
						t.Error("missing stream")
						return
					}
				}
				select {
				case <-conn.CloseChan():
				case <-time.After(time.Second):
				}
			}))
			defer upstream.Close()
			origin, _ := url.Parse(upstream.URL)
			proxy := httputil.NewSingleHostReverseProxy(origin)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == "GET" {
					gets.Add(1)
					if mode == "spdy" || mode == "deny-post" || mode == "drop-spdy" || mode == "timeout-spdy" {
						http.Error(w, "upgrade not supported", 405)
						return
					}
				} else {
					posts.Add(1)
				}
				proxy.ServeHTTP(w, r)
			}))
			defer server.Close()
			endpoint, _ := url.Parse(server.URL + "/api/v1/namespaces/shop/pods/demo/exec")
			timeout := 5 * time.Second
			if mode == "timeout" || mode == "timeout-spdy" {
				timeout = 250 * time.Millisecond
			}
			ctx, cancel := context.WithTimeout(context.Background(), timeout)
			defer cancel()
			result, err := Run(ctx, &rest.Config{Host: server.URL}, endpoint, Request{Shell: "bash", Command: "echo ok"})
			switch mode {
			case "deny-get", "deny-post":
				if !apierrors.IsForbidden(err) {
					t.Fatalf("expected forbidden, got %v", err)
				}
			case "drop-spdy", "lost-status", "timeout", "timeout-spdy":
				if err == nil {
					t.Fatal("missing status accepted")
				}
			default:
				if err != nil || result.Stdout != "out" || result.Stderr != "err" {
					t.Fatalf("result %+v %v", result, err)
				}
			}
			want := int32(0)
			if mode == "spdy" || mode == "deny-post" || mode == "drop-spdy" || mode == "timeout-spdy" {
				want = 1
			}
			if gets.Load() != 1 || posts.Load() != want {
				t.Fatalf("GET %d POST %d", gets.Load(), posts.Load())
			}
		})
	}
}

func TestCombinedLimit(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	o := &output{cancel: cancel}
	_, err := (channel{o, &o.stdout}).Write(make([]byte, maxOutput))
	if err != nil {
		t.Fatal(err)
	}
	_, err = (channel{o, &o.stderr}).Write([]byte("x"))
	if !errors.Is(err, ErrLimit) || ctx.Err() == nil {
		t.Fatal("did not cancel at combined limit")
	}
}
