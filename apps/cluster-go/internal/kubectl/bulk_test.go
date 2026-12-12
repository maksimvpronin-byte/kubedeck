package kubectl

import (
	"reflect"
	"strings"
	"testing"
)

func TestBulkGroups(t *testing.T) {
	p := BulkPlan{"delete", []BulkTarget{{Name: "a", Namespace: "x"}, {Name: "a", Namespace: "y"}, {Name: "b", Namespace: "x"}}}
	if !reflect.DeepEqual(p.Groups(), [][]int{{0, 2}, {1}}) {
		t.Fatal(p.Groups())
	}
	p.Action = "label"
	p.Targets[0].Labels = []string{"a=b"}
	if !reflect.DeepEqual(p.Groups(), [][]int{{0}, {1, 2}}) {
		t.Fatal(p.Groups())
	}
	p = BulkPlan{Action: "drain"}
	for i := 0; i < 51; i++ {
		p.Targets = append(p.Targets, BulkTarget{Name: "test"})
	}
	if len(p.Groups()[0]) != 50 {
		t.Fatal(p.Groups())
	}
	for i := range p.Targets {
		p.Targets[i].Name = strings.Repeat("x", 253)
	}
	if len(p.Groups()[0]) != 31 {
		t.Fatal(p.Groups())
	}
}
