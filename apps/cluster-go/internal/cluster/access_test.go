package cluster

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	auth "k8s.io/api/authorization/v1"
	"k8s.io/client-go/rest"
)

func TestReviewScope(t *testing.T) {
	type attributes = auth.ResourceAttributes
	received := make(chan attributes, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews" {
			t.Errorf("unexpected review %s %s", r.Method, r.URL.Path)
			w.WriteHeader(404)
			return
		}
		var review auth.SelfSubjectAccessReview
		if err := json.NewDecoder(r.Body).Decode(&review); err != nil || review.Spec.ResourceAttributes == nil {
			t.Errorf("invalid review %v", err)
			w.WriteHeader(400)
			return
		}
		received <- *review.Spec.ResourceAttributes
		review.Status.Allowed = true
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(review)
	}))
	defer server.Close()
	c := &Client{config: &rest.Config{Host: server.URL}, http: server.Client()}
	for _, tt := range []struct{ in, want attributes }{
		{attributes{Verb: "patch", Resource: "node", Namespace: "_cluster"}, attributes{Verb: "patch", Resource: "nodes"}},
		{attributes{Verb: "create", Resource: "pods", Subresource: "eviction"}, attributes{Verb: "create", Resource: "pods", Subresource: "eviction"}},
		{attributes{Verb: "update", Resource: "deployment", Subresource: "scale", Namespace: "shop"}, attributes{Verb: "update", Group: "apps", Resource: "deployments", Subresource: "scale", Namespace: "shop"}},
		{attributes{Verb: "get", Resource: "clusterroles", Namespace: "shop", Name: "reader"}, attributes{Verb: "get", Resource: "clusterroles", Group: "rbac.authorization.k8s.io", Name: "reader"}},
	} {
		ctx := context.Background()
		allowed, err := c.CanI(ctx, ctx, tt.in)
		if err != nil || !allowed {
			t.Fatalf("review failed %v", err)
		}
		if got := <-received; !reflect.DeepEqual(got, tt.want) {
			t.Errorf("got %+v, want %+v", got, tt.want)
		}
	}
}
