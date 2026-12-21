package cluster

import (
	"context"
	"encoding/base64"
	"encoding/json"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"net/http"
	"strings"
)

type SecretRequest struct{ Operation, Namespace, Name, Key, Encoded, UID, ResourceVersion string }

func (c *Client) Secret(ctx context.Context, in SecretRequest) (any, int) {
	if in.Name == "" || in.Namespace == "" {
		return nil, 400
	}
	raw, err := c.objects.Resource(schema.GroupVersionResource{Version: "v1", Resource: "secrets"}).Namespace(in.Namespace).Get(ctx, in.Name, metav1.GetOptions{})
	if err != nil {
		if apierrors.IsUnauthorized(err) {
			return nil, http.StatusUnauthorized
		}
		if apierrors.IsForbidden(err) {
			return nil, 403
		}
		if apierrors.IsNotFound(err) {
			return nil, 404
		}
		return nil, 502
	}
	data, _, err := unstructured.NestedStringMap(raw.Object, "data")
	if err != nil {
		return nil, 502
	}
	value, ok := data[in.Key]
	switch in.Operation {
	case "keys":
		return map[string]any{"metadata": map[string]string{"uid": string(raw.GetUID()), "resourceVersion": raw.GetResourceVersion()}, "type": raw.Object["type"], "immutable": raw.Object["immutable"], "data": data}, 200
	case "reveal":
		if !ok {
			return nil, 410
		}
		return map[string]any{"metadata": map[string]string{"uid": string(raw.GetUID()), "resourceVersion": raw.GetResourceVersion()}, "data": map[string]string{in.Key: value}}, 200
	case "update":
		if strings.TrimSpace(in.UID) == "" || strings.TrimSpace(in.ResourceVersion) == "" || string(raw.GetUID()) != in.UID || raw.GetResourceVersion() != in.ResourceVersion {
			return nil, http.StatusConflict
		}
		if raw.Object["immutable"] == true {
			return nil, 423
		}
		if !ok {
			return nil, 410
		}
		decoded, err := base64.StdEncoding.Strict().DecodeString(in.Encoded)
		if err != nil || len(decoded) > 2<<20 || base64.StdEncoding.EncodeToString(decoded) != in.Encoded {
			return nil, 422
		}
		data[in.Key] = in.Encoded
		if unstructured.SetNestedStringMap(raw.Object, data, "data") != nil {
			return nil, 502
		}
		body, err := json.Marshal(raw.Object)
		if err != nil {
			return nil, 502
		}
		// Preserve the fresh resourceVersion and unknown fields. Disable retries
		// and redirects even when a proxy loses the server's acknowledgement.
		endpoint := c.core.RESTClient().Put().Namespace(in.Namespace).Resource("secrets").Name(in.Name).URL()
		req, err := http.NewRequestWithContext(ctx, "PUT", endpoint.String(), strings.NewReader(string(body)))
		if err != nil {
			return nil, 502
		}
		req.GetBody = nil
		req.Header.Set("Content-Type", "application/json")
		resp, err := c.http.Transport.RoundTrip(req)
		if err != nil {
			return nil, 504
		}
		defer resp.Body.Close()
		if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == 409 || resp.StatusCode == 403 || resp.StatusCode == 404 {
			return nil, resp.StatusCode
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return nil, 504
		}
		return map[string]bool{"ok": true}, 200
	}
	return nil, 400
}
