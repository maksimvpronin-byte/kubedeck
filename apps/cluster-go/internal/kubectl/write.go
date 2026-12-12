package kubectl

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"slices"
	"strings"
	"time"
)

type Write struct {
	Operation, Executable, NoProxy, Input string
	Args                                  []string
	Seconds, Limit                        int
}
type Result struct{ Stdout, Stderr, Code string }

func (w Write) valid() bool {
	if w.Executable == "" || w.Seconds < 1 || w.Seconds > 330 || w.Limit < 1 || w.Limit > maxOutputBytes || len(w.Args) < 2 {
		return false
	}
	a := w.Args
	if w.Operation == "apply" || w.Operation == "dry-run" {
		if len(w.Input) == 0 || len(w.Input) > 5<<20 {
			return false
		}
		if w.Operation == "apply" {
			return slices.Equal(a, []string{"apply", "-f", "-"})
		}
		return slices.Equal(a, []string{"apply", "--dry-run=server", "-f", "-", "-o", "yaml"})
	}
	if w.Input != "" || a[0] != w.Operation {
		return false
	}
	for _, arg := range a[1:] {
		if arg == "" || strings.ContainsAny(arg, "\x00\r\n") {
			return false
		}
		if strings.HasPrefix(arg, "-") && !slices.Contains([]string{"-n", "-o", "--force", "--wait=false", "--grace-period=0", "--overwrite", "--ignore-daemonsets", "--delete-emptydir-data", "--timeout=300s"}, arg) && !strings.HasPrefix(arg, "--replicas=") && !strings.HasPrefix(arg, "--from=cronjob/") {
			return false
		}
	}
	switch w.Operation {
	case "cordon", "uncordon":
		for _, name := range a[1:] {
			if !resourceIdentifier.MatchString(name) || strings.HasPrefix(name, "-") {
				return false
			}
		}
		return true
	case "drain":
		return len(a) == 5 && slices.Equal(a[2:], []string{"--ignore-daemonsets", "--delete-emptydir-data", "--timeout=300s"})
	case "delete":
		return len(a) >= 4 && slices.Contains(a, "--wait=false")
	case "label":
		return len(a) >= 4 && a[1] == "nodes"
	case "create":
		return len(a) >= 4 && a[1] == "job" && strings.HasPrefix(a[3], "--from=cronjob/")
	case "scale":
		return len(a) >= 3 && strings.HasPrefix(a[2], "--replicas=")
	case "rollout":
		return len(a) >= 3 && a[1] == "restart"
	}
	return false
}
func RunWrite(parent context.Context, kubeconfig string, w Write) Result {
	if !w.valid() {
		return Result{Code: "INVALID_REQUEST"}
	}
	ctx, cancel := context.WithTimeout(parent, time.Duration(w.Seconds)*time.Second)
	defer cancel()
	args := append([]string{"--kubeconfig", kubeconfig, fmt.Sprintf("--request-timeout=%ds", max(5, w.Seconds-5))}, w.Args...)
	cmd := exec.CommandContext(ctx, w.Executable, args...)
	configureCancellation(cmd)
	cmd.WaitDelay = time.Second
	cmd.Env = append(os.Environ(), "NO_PROXY="+w.NoProxy, "no_proxy="+w.NoProxy)
	cmd.Stdin = strings.NewReader(w.Input)
	budget := &outputBudget{left: w.Limit, cancel: cancel}
	out, stderr := boundedOutput{budget: budget}, boundedOutput{budget: budget}
	cmd.Stdout, cmd.Stderr = &out, &stderr
	err := cmd.Run()
	result := Result{Stdout: out.body.String()}
	switch {
	case budget.exceeded || ctx.Err() != nil:
		result.Code = "WRITE_OUTCOME_UNKNOWN"
	case errors.Is(err, exec.ErrNotFound) || errors.Is(err, fs.ErrNotExist):
		result.Code = "KUBECTL_NOT_FOUND"
	case err != nil:
		result.Code = "KUBECTL_COMMAND_FAILED"
		message := stderr.body.String()
		for _, marker := range []string{"unexpected eof", "connection reset", "timeout", "timed out", "deadline exceeded", " eof", "broken pipe"} {
			if strings.Contains(strings.ToLower(message), marker) {
				result.Code = "WRITE_OUTCOME_UNKNOWN"
			}
		}
		if w.Input == "" {
			result.Stderr = message
		} else {
			result.Stdout = ""
		}
	}
	return result
}
