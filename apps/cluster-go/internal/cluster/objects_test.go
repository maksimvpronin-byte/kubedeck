package cluster

import (
	"encoding/json"
	"strings"
	"testing"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

func TestSecretsListKeepsKeysButDropsValuesAndAnnotations(t *testing.T) {
	item := unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "v1", "kind": "Secret",
		"type": "Opaque", "immutable": true,
		"metadata": map[string]any{
			"name":        "fixture",
			"annotations": map[string]any{"last-applied": "fixture-sensitive-annotation"},
		},
		"data":       map[string]any{"password": "fixture-sensitive-value"},
		"stringData": map[string]any{"username": "fixture-sensitive-text"},
	}}
	projected := secretListItem(item)
	data, err := json.Marshal(projected)
	if err != nil {
		t.Fatal(err)
	}
	output := string(data)
	if strings.Contains(output, "fixture-sensitive") || strings.Contains(output, "annotations") {
		t.Fatalf("secret data crossed the helper boundary: %s", output)
	}
	keys, _, err := unstructured.NestedStringMap(projected.Object, "data")
	if err != nil || len(keys) != 2 || keys["password"] != "" || keys["username"] != "" || projected.GetName() != "fixture" {
		t.Fatalf("unexpected secret projection: %s", output)
	}
}
