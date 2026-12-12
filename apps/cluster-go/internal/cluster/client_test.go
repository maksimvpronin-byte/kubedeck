package cluster

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

func TestExplicitKubeconfigReadsNamespacesOverTLS(t *testing.T) {
	requests := make(chan string, 2)
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests <- r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		if r.Header.Get("Authorization") != "Bearer selected-token" {
			w.WriteHeader(http.StatusForbidden)
			fmt.Fprint(w, `{"apiVersion":"v1","kind":"Status","status":"Failure","reason":"Forbidden","code":403}`)
			return
		}
		fmt.Fprint(w, `{"apiVersion":"v1","kind":"NamespaceList","items":[{"metadata":{"name":"default"}},{"metadata":{"name":"shop"}}]}`)
	}))
	defer server.Close()

	dir := t.TempDir()
	cert := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw})
	if err := os.WriteFile(filepath.Join(dir, "ca.pem"), cert, 0600); err != nil {
		t.Fatal(err)
	}
	writeProfile := func(filename, token string) string {
		t.Helper()
		profile := filepath.Join(dir, filename)
		yaml := fmt.Sprintf(`apiVersion: v1
kind: Config
current-context: chosen
contexts:
- name: chosen
  context: {cluster: test, user: chosen}
clusters:
- name: test
  cluster: {server: %s/prefix, certificate-authority: ca.pem}
users:
- name: chosen
  user: {token: %s}
`, server.URL, token)
		if err := os.WriteFile(profile, []byte(yaml), 0600); err != nil {
			t.Fatal(err)
		}
		return profile
	}

	selected := writeProfile("selected", "selected-token")
	other := writeProfile("other", "other-token")
	t.Setenv("KUBECONFIG", other)
	client, err := Open(selected)
	if err != nil {
		t.Fatal(err)
	}
	names, err := client.ListNamespaces(t.Context())
	if err != nil || len(names.Items) != 2 || names.Items[0].Name != "default" || names.Items[1].Name != "shop" {
		t.Fatalf("namespaces = %v, error = %v", names, err)
	}

	unprivileged, err := Open(other)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := unprivileged.ListNamespaces(t.Context()); !apierrors.IsForbidden(err) {
		t.Fatalf("expected Kubernetes forbidden error, got %v", err)
	}
	close(requests)
	for path := range requests {
		if path != "/prefix/api/v1/namespaces" {
			t.Errorf("unexpected request path %q", path)
		}
	}

	if _, err := Open(filepath.Join(dir, "missing")); err == nil {
		t.Fatal("missing explicit file must fail even when KUBECONFIG is set")
	}
	if _, err := Open(""); err == nil {
		t.Fatal("empty explicit path must fail")
	}
}

func TestListNamespacesCancellationReachesServer(t *testing.T) {
	received := make(chan struct{})
	canceled := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(received)
		<-r.Context().Done()
		close(canceled)
	}))
	defer server.Close()
	filename := filepath.Join(t.TempDir(), "kubeconfig")
	file, err := os.Create(filename)
	if err != nil {
		t.Fatal(err)
	}
	_, err = io.WriteString(file, "apiVersion: v1\nkind: Config\ncurrent-context: test\ncontexts:\n- name: test\n  context: {cluster: test}\nclusters:\n- name: test\n  cluster: {server: "+server.URL+"}\n")
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		t.Fatal(err)
	}
	client, err := Open(filename)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	finished := make(chan error, 1)
	go func() {
		_, err := client.ListNamespaces(ctx)
		finished <- err
	}()
	select {
	case <-received:
		cancel()
	case err := <-finished:
		t.Fatalf("request finished before reaching server: %v", err)
	}
	if err := <-finished; err == nil {
		t.Fatal("expected cancelled request to return an error")
	}
	<-canceled
}

func TestExplicitProxyCarriesKubernetesTLS(t *testing.T) {
	api := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"apiVersion":"v1","kind":"NamespaceList","items":[]}`)
	}))
	defer api.Close()
	address := api.Listener.Addr().String()
	tunneled := make(chan struct{}, 1)
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodConnect || r.Host != address {
			http.Error(w, "unexpected proxy destination", http.StatusBadRequest)
			return
		}
		upstream, err := net.Dial("tcp", address)
		if err != nil {
			http.Error(w, "fixture API unreachable", http.StatusBadGateway)
			return
		}
		client, _, err := http.NewResponseController(w).Hijack()
		if err != nil {
			upstream.Close()
			return
		}
		if _, err := io.WriteString(client, "HTTP/1.1 200 Connection Established\r\n\r\n"); err != nil {
			client.Close()
			upstream.Close()
			return
		}
		tunneled <- struct{}{}
		copyAndClose := func(dst, src net.Conn) {
			defer dst.Close()
			_, _ = io.Copy(dst, src)
		}
		go copyAndClose(upstream, client)
		go copyAndClose(client, upstream)
	}))
	defer proxy.Close()

	cert := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: api.Certificate().Raw})
	profile := fmt.Sprintf(`apiVersion: v1
kind: Config
current-context: test
contexts:
- name: test
  context: {cluster: test}
clusters:
- name: test
  cluster: {server: %q, proxy-url: %q, certificate-authority-data: %q}
`, api.URL, proxy.URL, base64.StdEncoding.EncodeToString(cert))
	filename := filepath.Join(t.TempDir(), "kubeconfig")
	if err := os.WriteFile(filename, []byte(profile), 0600); err != nil {
		t.Fatal(err)
	}
	client, err := Open(filename)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.ListNamespaces(t.Context()); err != nil {
		t.Fatal(err)
	}
	select {
	case <-tunneled:
	default:
		t.Fatal("expected a CONNECT tunnel to the selected API server")
	}
}

func TestExecProviderUsesNonInteractiveCredentials(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer plugin-token" {
			t.Error("API request did not carry the exec credential")
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"apiVersion":"v1","kind":"NamespaceList","items":[]}`)
	}))
	defer server.Close()
	cert := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw})
	caData := base64.StdEncoding.EncodeToString(cert)
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, version := range []string{"client.authentication.k8s.io/v1", "client.authentication.k8s.io/v1beta1"} {
		t.Run(filepath.Base(version), func(t *testing.T) {
			filename := filepath.Join(t.TempDir(), "kubeconfig")
			profile := fmt.Sprintf(`apiVersion: v1
kind: Config
current-context: test
contexts:
- name: test
  context: {cluster: test, user: plugin}
clusters:
- name: test
  cluster: {server: %q, certificate-authority-data: %q}
users:
- name: plugin
  user:
    exec:
      apiVersion: %q
      command: %q
      interactiveMode: IfAvailable
      provideClusterInfo: true
      env:
      - name: KUBEDECK_TEST_EXEC_PLUGIN
        value: enabled
`, server.URL, caData, version, executable)
			if err := os.WriteFile(filename, []byte(profile), 0600); err != nil {
				t.Fatal(err)
			}
			client, err := Open(filename)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := client.ListNamespaces(t.Context()); err != nil {
				t.Fatal(err)
			}

			profile = strings.Replace(profile, "interactiveMode: IfAvailable", "interactiveMode: Always", 1)
			if err := os.WriteFile(filename, []byte(profile), 0600); err != nil {
				t.Fatal(err)
			}
			interactive, err := Open(filename)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := interactive.ListNamespaces(t.Context()); err == nil || !strings.Contains(err.Error(), "cannot support interactive mode") {
				t.Fatalf("expected refusal of interactive credential plugin, got %v", err)
			}
		})
	}
}

func TestMain(m *testing.M) {
	if os.Getenv("KUBEDECK_TEST_EXEC_PLUGIN") != "enabled" {
		os.Exit(m.Run())
	}
	var info struct {
		APIVersion string `json:"apiVersion"`
		Spec       struct {
			Interactive bool `json:"interactive"`
			Cluster     struct {
				Server string `json:"server"`
			} `json:"cluster"`
		} `json:"spec"`
	}
	if err := json.Unmarshal([]byte(os.Getenv("KUBERNETES_EXEC_INFO")), &info); err != nil || info.Spec.Interactive || info.Spec.Cluster.Server == "" {
		fmt.Fprintln(os.Stderr, "expected non-interactive exec credentials with cluster info")
		os.Exit(1)
	}
	fmt.Printf(`{"apiVersion":%q,"kind":"ExecCredential","status":{"token":"plugin-token"}}`, info.APIVersion)
}
