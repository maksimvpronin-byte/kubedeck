package cluster

import (
	"context"
	"errors"
	"io"

	"k8s.io/apimachinery/pkg/util/validation"
)

type MetricsOperation string

const (
	PodMetrics     MetricsOperation = "pod-metrics"
	NodeMetrics    MetricsOperation = "node-metrics"
	ResourceQuotas MetricsOperation = "resource-quotas"
	NodeDisk       MetricsOperation = "node-disk"
)

var ErrInvalidMetricsTarget = errors.New("invalid Kubernetes metrics target")

// Metrics returns the Kubernetes JSON as sent. Quantities and scrape times
// retain their precision until the table and history parsers consume them.
func (c *Client) Metrics(ctx context.Context, operation MetricsOperation, namespace, node string) ([]byte, error) {
	var segments []string
	var limit int64 = 8 << 20
	switch operation {
	case "ready":
		segments = []string{"readyz"}
		limit = 1 << 20
	case PodMetrics:
		segments = []string{"apis", "metrics.k8s.io", "v1beta1"}
		if namespace == "" {
			namespace = c.namespace
		}
		if namespace != "_all" {
			if len(validation.IsDNS1123Label(namespace)) != 0 {
				return nil, ErrInvalidMetricsTarget
			}
			segments = append(segments, "namespaces", namespace)
		}
		segments = append(segments, "pods")
	case NodeMetrics:
		segments = []string{"apis", "metrics.k8s.io", "v1beta1", "nodes"}
	case ResourceQuotas:
		segments = []string{"api", "v1", "resourcequotas"}
		limit = 16 << 20
	case NodeDisk:
		if len(validation.IsDNS1123Subdomain(node)) != 0 {
			return nil, ErrInvalidMetricsTarget
		}
		segments = []string{"api", "v1", "nodes", node, "proxy", "stats", "summary"}
	default:
		return nil, ErrInvalidMetricsTarget
	}

	body, err := c.core.RESTClient().Get().AbsPath(segments...).SetHeader("Accept", "application/json").Stream(ctx)
	if err != nil {
		return nil, err
	}
	defer body.Close()

	data, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, ErrListTooLarge
	}
	return data, nil
}
