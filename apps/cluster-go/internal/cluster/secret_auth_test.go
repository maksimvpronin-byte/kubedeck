package cluster

import (
	"fmt"
	"k8s.io/client-go/rest"
	"net/http"
	"testing"
)

func TestSecretUnauthorized(t *testing.T) {
	for _, method := range []string{"GET", "PUT"} {
		t.Run(method, func(t *testing.T) {
			c := directTestClient(t, func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				if r.Method == method {
					w.WriteHeader(http.StatusUnauthorized)
					fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Unauthorized","code":401}`)
					return
				}
				fmt.Fprint(w, `{"apiVersion":"v1","kind":"Secret","metadata":{"name":"demo","uid":"abc","resourceVersion":"1"},"data":{"a":"YQ=="}}`)
			})
			c.http = c.core.RESTClient().(*rest.RESTClient).Client
			body, status := c.Secret(t.Context(), SecretRequest{Operation: "update", Namespace: "default", Name: "demo", UID: "abc", ResourceVersion: "1", Key: "a", Encoded: "Yg=="})
			if status != http.StatusUnauthorized || body != nil {
				t.Fatalf("expected 401 without data, got %d", status)
			}
		})
	}
}
