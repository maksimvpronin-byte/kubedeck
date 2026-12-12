package kubectl

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDetailRunnerBoundsOutputAndCancels(t *testing.T) {
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("KUBEDECK_TEST_DETAIL_COMMAND", "1")
	marker := filepath.Join(t.TempDir(), "started")
	t.Setenv("KUBEDECK_TEST_DETAIL_MARKER", marker)

	detail := Detail{Operation: "describe", Resource: "pods", Namespace: "shop", Name: "overflow", Executable: executable}
	if data, failure := RunDetail(t.Context(), filepath.Join(t.TempDir(), "kubeconfig"), detail); data != nil || failure == nil || failure.Code != "OUTPUT_TOO_LARGE" {
		t.Fatalf("overflow returned %d bytes, failure=%v", len(data), failure)
	}
	detail.Name = "sleep"
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	finished := make(chan *Failure, 1)
	go func() {
		_, failure := RunDetail(ctx, "kubeconfig", detail)
		finished <- failure
	}()
	deadline := time.After(5 * time.Second)
	for {
		if _, err := os.Stat(marker); err == nil {
			break
		}
		select {
		case <-deadline:
			t.Fatal("fixture command did not start")
		case failure := <-finished:
			t.Fatalf("command stopped before cancel: %v", failure)
		case <-time.After(10 * time.Millisecond):
		}
	}
	cancel()
	select {
	case failure := <-finished:
		if failure == nil || failure.Code != "KUBECTL_CANCELLED" {
			t.Fatalf("unexpected cancellation result: %v", failure)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("cancelled command did not terminate")
	}
}

func TestMain(m *testing.M) {
	if os.Getenv("KUBEDECK_TEST_DETAIL_COMMAND") != "1" {
		os.Exit(m.Run())
	}
	switch os.Args[len(os.Args)-1] {
	case "overflow":
		chunk := bytes.Repeat([]byte{'a'}, 64<<10)
		for range 300 {
			if _, err := os.Stdout.Write(chunk); err != nil {
				os.Exit(1)
			}
		}
	case "sleep":
		if err := os.WriteFile(os.Getenv("KUBEDECK_TEST_DETAIL_MARKER"), []byte("ready"), 0600); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		time.Sleep(45 * time.Second)
	default:
		os.Exit(2)
	}
}
