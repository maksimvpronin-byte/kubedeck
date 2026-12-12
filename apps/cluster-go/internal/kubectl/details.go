package kubectl

import (
	"bytes"
	"context"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"regexp"
	"sync"
	"time"
)

const maxOutputBytes = 16 << 20

var resourceIdentifier = regexp.MustCompile(`^[A-Za-z0-9._:][A-Za-z0-9._:-]*$`)

type Detail struct {
	Operation  string `json:"operation"`
	Resource   string `json:"resource"`
	Namespace  string `json:"namespace"`
	Name       string `json:"name"`
	Executable string `json:"executable"`
	NoProxy    string `json:"noProxy"`
}

type Failure struct {
	Code   string
	Stderr string
}

func (detail Detail) args(kubeconfig string) ([]string, bool) {
	if len(detail.Executable) == 0 || !resourceIdentifier.MatchString(detail.Resource) || !resourceIdentifier.MatchString(detail.Name) ||
		len(detail.Resource) > 128 || len(detail.Name) > 253 || len(detail.Namespace) > 253 {
		return nil, false
	}
	args := []string{"--kubeconfig", kubeconfig, "--request-timeout=25s"}
	switch detail.Operation {
	case "yaml":
		args = append(args, "get", "-o", "yaml")
	case "describe":
		args = append(args, "describe")
	default:
		return nil, false
	}
	if detail.Namespace != "_cluster" {
		if !resourceIdentifier.MatchString(detail.Namespace) {
			return nil, false
		}
		args = append(args, "-n", detail.Namespace)
	}
	return append(args, "--", detail.Resource, detail.Name), true
}

type outputBudget struct {
	mu       sync.Mutex
	left     int
	exceeded bool
	cancel   context.CancelFunc
}

type boundedOutput struct {
	budget *outputBudget
	body   bytes.Buffer
}

func (w *boundedOutput) Write(p []byte) (int, error) {
	w.budget.mu.Lock()
	defer w.budget.mu.Unlock()
	if len(p) > w.budget.left {
		w.budget.exceeded = true
		w.budget.cancel()
		return 0, errors.New("kubectl output limit exceeded")
	}
	w.budget.left -= len(p)
	return w.body.Write(p)
}

func RunDetail(ctx context.Context, kubeconfig string, detail Detail) ([]byte, *Failure) {
	args, ok := detail.args(kubeconfig)
	if !ok {
		return nil, &Failure{Code: "INVALID_IDENTIFIER"}
	}
	cmdCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cmdCtx, detail.Executable, args...)
	configureCancellation(cmd)
	cmd.Env = append(os.Environ(), "NO_PROXY="+detail.NoProxy, "no_proxy="+detail.NoProxy)
	cmd.WaitDelay = time.Second
	budget := &outputBudget{left: maxOutputBytes, cancel: cancel}
	stdout, stderr := boundedOutput{budget: budget}, boundedOutput{budget: budget}
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()

	switch {
	case budget.exceeded:
		return nil, &Failure{Code: "OUTPUT_TOO_LARGE"}
	case errors.Is(cmdCtx.Err(), context.DeadlineExceeded):
		return nil, &Failure{Code: "TIMEOUT"}
	case cmdCtx.Err() != nil:
		return nil, &Failure{Code: "KUBECTL_CANCELLED"}
	case errors.Is(err, exec.ErrNotFound) || errors.Is(err, fs.ErrNotExist):
		return nil, &Failure{Code: "KUBECTL_NOT_FOUND"}
	case err != nil:
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			return nil, &Failure{Code: "KUBECTL_COMMAND_FAILED", Stderr: stderr.body.String()}
		}
		return nil, &Failure{Code: "KUBECTL_START_FAILED"}
	default:
		return stdout.body.Bytes(), nil
	}
}
