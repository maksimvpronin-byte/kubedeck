package kubectl

import "testing"

func TestUIDGuardedDelete(t *testing.T) {
	w := Write{Operation: "delete", Executable: "fixture", Seconds: 45, Limit: 4096, Input: `{"apiVersion":"v1","kind":"DeleteOptions","preconditions":{"uid":"pod-1"},"propagationPolicy":"Background","gracePeriodSeconds":0}`, Args: []string{"delete", "--raw", "/api/v1/namespaces/dev/pods/api", "-f", "-"}}
	for _, path := range []string{"/api/v1/namespaces/dev/pods/api", "/api/v1/namespaces/dev", "/apis/rbac.authorization.k8s.io/v1/clusterroles/system:reader", "/apis/apps/v1/namespaces/dev/deployments/web"} {
		w.Args[2] = path
		if !w.valid() {
			t.Fatal(path)
		}
	}
	w.Input = `{"apiVersion":"v1","kind":"DeleteOptions","propagationPolicy":"Background"}`
	if w.valid() {
		t.Fatal("accepted missing UID")
	}
	w.Input = ""
	w.Args = []string{"delete", "pods", "api", "--wait=false"}
	if w.valid() {
		t.Fatal("accepted name-only delete")
	}
}

func TestEvictionRequiresMatchingPodAndUID(t *testing.T) {
	w := Write{Operation: "create", Executable: "fixture", Seconds: 20, Limit: 4096, Args: []string{"create", "--raw", "/api/v1/namespaces/shop/pods/web/eviction", "-f", "-"}}
	w.Input = `{"kind":"Eviction","apiVersion":"policy/v1","metadata":{"namespace":"shop","name":"web"}}`
	if w.valid() {
		t.Fatal("accepted unguarded eviction")
	}
	w.Input = `{"kind":"Eviction","apiVersion":"policy/v1","metadata":{"namespace":"shop","name":"web"},"deleteOptions":{"preconditions":{"uid":"x"}}}`
	if !w.valid() {
		t.Fatal("rejected valid eviction")
	}
	w.Args[2] = "/api/v1/namespaces/shop/pods/other/eviction"
	if w.valid() {
		t.Fatal("accepted mismatched name")
	}
}

func TestUpdateOnly(t *testing.T) {
	w := Write{Operation: "replace", Executable: "fixture", Seconds: 30, Limit: 4096, Args: []string{"replace", "-f", "-"}, Input: `{"metadata":{"uid":"u","resourceVersion":"2"}}`}
	if !w.valid() {
		t.Fatal("conditional replace rejected")
	}
	w.Input = `{"metadata":{"uid":"u"}}`
	if w.valid() {
		t.Fatal("unconditional replace accepted")
	}
	w.Operation = "apply"
	w.Args[0] = "apply"
	if w.valid() {
		t.Fatal("create-on-missing accepted")
	}
}

func TestManifestFailure(t *testing.T) {
	for message, expected := range map[string]string{
		`The Deployment "hidden" is invalid: spec.template.spec.containers[0].image: Required value`: "Required value (spec.template.spec.containers[0].image)",
		`strict decoding error: unknown field "spec.replicaz"`:                                       "unknown field (spec.replicaz)",
		`Secret "hidden" is invalid: data.private: Invalid value: secret`:                            "Invalid",
		`unexpected response: private`:                                                               "",
	} {
		if got := manifestFailure(message); got != expected {
			t.Errorf("got %q, want %q", got, expected)
		}
	}
}
