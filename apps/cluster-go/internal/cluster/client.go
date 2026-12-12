package cluster

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"sync"
	"time"

	coreapi "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/dynamic"
	corev1 "k8s.io/client-go/kubernetes/typed/core/v1"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	"k8s.io/client-go/util/flowcontrol"
	"kubedeck/cluster-go/internal/podlogs"
)

type Client struct {
	core             corev1.CoreV1Interface
	objects          dynamic.Interface
	namespace        string
	config           *rest.Config
	http             *http.Client
	discoveryMu      sync.Mutex
	discoveryPending *discoveryLoad
	catalog          *resourceCatalog
	catalogUntil     time.Time
}

// Open takes the absolute kubeconfig path chosen by the trusted caller.
func Open(kubeconfigPath string) (*Client, error) {
	if !filepath.IsAbs(kubeconfigPath) {
		return nil, errors.New("an absolute kubeconfig path is required")
	}
	rules := &clientcmd.ClientConfigLoadingRules{ExplicitPath: kubeconfigPath}
	raw, err := rules.Load()
	if err != nil {
		return nil, fmt.Errorf("load selected kubeconfig: %w", err)
	}

	selectedContext := raw.Contexts[raw.CurrentContext]
	if raw.CurrentContext == "" || selectedContext == nil {
		return nil, errors.New("selected kubeconfig has no valid current context")
	}
	selectedCluster := raw.Clusters[selectedContext.Cluster]
	if selectedCluster == nil || selectedCluster.Server == "" {
		return nil, errors.New("current context has no API server")
	}
	cfg, err := clientcmd.NewNonInteractiveClientConfig(*raw, raw.CurrentContext, &clientcmd.ConfigOverrides{}, rules).ClientConfig()
	if err != nil {
		return nil, fmt.Errorf("configure selected Kubernetes context: %w", err)
	}
	if cfg.ExecProvider != nil {
		cfg.ExecProvider.StdinUnavailable = true
		cfg.ExecProvider.StdinUnavailableMessage = "KubeDeck runs credentials plugins without an interactive terminal"
	}

	httpClient, err := rest.HTTPClientFor(cfg)
	if err != nil {
		return nil, fmt.Errorf("build Kubernetes transport: %w", err)
	}
	transport := httpClient.Transport
	if transport == nil {
		transport = http.DefaultTransport
	}
	httpClient.Transport = watchReadTransport{transport}
	// One limiter is shared by discovery, watches and interactive panels.
	// A cold open followed by Overview and Search needs roughly 40 reads.
	cfg.RateLimiter = flowcontrol.NewTokenBucketRateLimiter(20, 40)
	core, err := corev1.NewForConfigAndClient(cfg, httpClient)
	if err != nil {
		return nil, fmt.Errorf("build Kubernetes client: %w", err)
	}
	objects, err := dynamic.NewForConfigAndClient(cfg, httpClient)
	if err != nil {
		return nil, fmt.Errorf("build dynamic Kubernetes client: %w", err)
	}
	namespace := selectedContext.Namespace
	if namespace == "" {
		namespace = "default"
	}
	return &Client{core: core, objects: objects, namespace: namespace, config: cfg, http: httpClient}, nil
}

func (c *Client) ListNamespaces(ctx context.Context) (*coreapi.NamespaceList, error) {
	return c.core.Namespaces().List(ctx, metav1.ListOptions{})
}

func (c *Client) FollowPodLogs(ctx context.Context, namespace, pod string, options coreapi.PodLogOptions) (io.ReadCloser, error) {
	pods := c.core.Pods(namespace)
	names, err := podlogs.Targets(ctx, pods, podlogs.Options{Pod: pod, Container: options.Container})
	if err != nil {
		return nil, err
	}
	options.Container = names[0]
	return pods.GetLogs(pod, &options).Stream(ctx)
}
