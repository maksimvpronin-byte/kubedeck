package podlogs

import (
	"bytes"
	"errors"
	"slices"
	"strings"
	"testing"

	core "k8s.io/api/core/v1"
)

func TestLogBudgetIncludesPrefixesAndEarlierContainers(t *testing.T) {
	var out bytes.Buffer
	long := strings.Repeat("x", 70000)
	want := "[a] " + long + "\n[a] \n[a] end"
	if err := appendLog(&out, strings.NewReader(long+"\n\nend"), "[a] ", len(want)); err != nil || out.String() != want {
		t.Fatalf("incorrect prefixed log: size %d, error %v", out.Len(), err)
	}
	if err := appendLog(&out, strings.NewReader("line"), "[b] ", len(want)+7); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("combined limit: %v", err)
	}
	out.Reset()
	if err := appendLog(&out, strings.NewReader(""), "prefix", 0); err != nil || out.Len() != 0 {
		t.Fatal("empty log should have no prefix")
	}
}

func TestContainerSelection(t *testing.T) {
	pod := &core.Pod{Spec: core.PodSpec{InitContainers: []core.Container{{Name: "init"}}, Containers: []core.Container{{Name: "app"}, {Name: "side"}}, EphemeralContainers: []core.EphemeralContainer{{EphemeralContainerCommon: core.EphemeralContainerCommon{Name: "debug"}}}}}
	for _, tc := range []struct {
		preferred string
		all       bool
		want      []string
	}{
		{"side", true, []string{"init", "app", "side", "debug"}},
		{"side", false, []string{"side"}},
		{"missing", false, []string{"app"}},
	} {
		pod.Annotations = map[string]string{"kubectl.kubernetes.io/default-container": tc.preferred}
		got, err := containers(pod, tc.all)
		if err != nil || !slices.Equal(got, tc.want) {
			t.Fatalf("selection %v, %v", got, err)
		}
	}
}
