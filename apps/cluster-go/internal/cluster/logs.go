package cluster

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"kubedeck/cluster-go/internal/podlogs"
)

var ErrDeploymentReplaced = errors.New("deployment was replaced")
var ErrSelectorMissing = errors.New("deployment selector is missing")

func (c *Client) GetPodLogs(ctx context.Context, namespace string, opt podlogs.Options) ([]byte, error) {
	return podlogs.Read(ctx, c.core.Pods(namespace), opt)
}

func (c *Client) DeploymentLogTargets(ctx context.Context, namespace, name, uid string) (*ObjectList, error) {
	deployments := schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "deployments"}
	read, cancel := context.WithTimeout(ctx, 30*time.Second)
	deployment, err := c.objects.Resource(deployments).Namespace(namespace).Get(read, name, metav1.GetOptions{})
	cancel()
	if err != nil {
		return nil, err
	}
	if uid != "" && string(deployment.GetUID()) != uid {
		return nil, ErrDeploymentReplaced
	}
	selector, err := deploymentSelector(deployment.Object)
	if err != nil {
		return nil, err
	}
	pods := schema.GroupVersionResource{Version: "v1", Resource: "pods"}
	list, stop := context.WithTimeout(ctx, 30*time.Second)
	defer stop()
	return listPages(list, c.objects.Resource(pods).Namespace(namespace), pods, metav1.APIResource{Kind: "Pod", Namespaced: true}, metav1.ListOptions{LabelSelector: selector}, 16<<20)
}

func deploymentSelector(object map[string]any) (string, error) {
	data, err := json.Marshal(object)
	if err != nil {
		return "", err
	}
	if len(data) > 4<<20 {
		return "", ErrListTooLarge
	}
	var spec struct {
		Spec struct {
			Selector *metav1.LabelSelector `json:"selector"`
		} `json:"spec"`
	}
	if err = json.Unmarshal(data, &spec); err != nil {
		return "", err
	}
	selector, err := metav1.LabelSelectorAsSelector(spec.Spec.Selector)
	if err != nil || spec.Spec.Selector == nil || selector.Empty() {
		return "", ErrSelectorMissing
	}
	return selector.String(), nil
}
