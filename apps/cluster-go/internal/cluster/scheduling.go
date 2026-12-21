package cluster

import (
	"context"
	"encoding/json"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
)

type SchedulingResult struct {
	Code     string
	Changed  bool
	Observed *bool
}

func schedulingError(err error) string {
	switch {
	case apierrors.IsForbidden(err):
		return "FORBIDDEN"
	case apierrors.IsUnauthorized(err):
		return "UNAUTHORIZED"
	case apierrors.IsNotFound(err):
		return "NOT_FOUND"
	case apierrors.IsConflict(err):
		return "CONFLICT"
	case apierrors.IsInvalid(err):
		return "INVALID_REQUEST"
	case apierrors.IsTooManyRequests(err):
		return "TOO_MANY_REQUESTS"
	}
	return ""
}

// Single-node requests only. A lost PATCH response never authorizes a retry.
func (c *Client) SetUnschedulable(ctx context.Context, name, uid string, desired bool) SchedulingResult {
	nodes := c.objects.Resource(schema.GroupVersionResource{Version: "v1", Resource: "nodes"})
	current, err := nodes.Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		code := schedulingError(err)
		if code == "" {
			code = "CLUSTER_UNAVAILABLE"
		}
		return SchedulingResult{Code: code}
	}
	value, _, err := unstructured.NestedBool(current.Object, "spec", "unschedulable")
	if err != nil || uid == "" || string(current.GetUID()) != uid || current.GetName() != name || current.GetResourceVersion() == "" {
		return SchedulingResult{Code: "CONFLICT"}
	}
	if value == desired {
		return SchedulingResult{}
	}
	patch, _ := json.Marshal(map[string]any{"metadata": map[string]string{"uid": uid, "resourceVersion": current.GetResourceVersion()}, "spec": map[string]bool{"unschedulable": desired}})
	write, stop := context.WithTimeout(ctx, 20*time.Second)
	defer stop()
	response, err := c.core.RESTClient().Patch(types.MergePatchType).Resource("nodes").Name(name).SetHeader("Accept", "application/json").MaxRetries(0).Body(patch).Do(write).Raw()
	if err == nil {
		var updated unstructured.Unstructured
		if json.Unmarshal(response, &updated) == nil && updated.GetName() == name && updated.GetUID() == current.GetUID() {
			actual, _, e := unstructured.NestedBool(updated.Object, "spec", "unschedulable")
			if e == nil && actual == desired {
				return SchedulingResult{Changed: true}
			}
		}
	} else if code := schedulingError(err); code != "" {
		return SchedulingResult{Code: code}
	}
	result := SchedulingResult{Code: "WRITE_OUTCOME_UNKNOWN"}
	if ctx.Err() == nil {
		after, e := nodes.Get(ctx, name, metav1.GetOptions{})
		if e == nil && after.GetUID() == current.GetUID() && after.GetName() == name {
			observed, _, e := unstructured.NestedBool(after.Object, "spec", "unschedulable")
			if e == nil {
				result.Observed = &observed
			}
		}
	}
	return result
}
