package kubectl

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"regexp"
	"sigs.k8s.io/yaml"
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

var objectPath = regexp.MustCompile(`^/(api/v1|apis/[a-z0-9][a-z0-9.-]*/[a-z0-9]+)/(namespaces/[a-zA-Z0-9_][a-zA-Z0-9_.-]*/)?[a-z0-9][a-z0-9-]*/[a-zA-Z0-9_][a-zA-Z0-9_.:-]*$`)

type deleteOptions struct {
	APIVersion, Kind, PropagationPolicy string
	Preconditions                       struct{ UID string }
	GracePeriodSeconds                  *int
}

func (w Write) valid() bool {
	if w.Executable == "" || w.Seconds < 1 || w.Seconds > 330 || w.Limit < 1 || w.Limit > maxOutputBytes || len(w.Args) < 2 {
		return false
	}
	a := w.Args
	if w.Operation == "replace" || w.Operation == "dry-run" {
		if len(w.Input) == 0 || len(w.Input) > 5<<20 {
			return false
		}
		if w.Operation == "replace" {
			var obj struct {
				Metadata struct{ UID, ResourceVersion string }
			}
			if yaml.Unmarshal([]byte(w.Input), &obj) != nil || obj.Metadata.UID == "" || strings.TrimSpace(obj.Metadata.ResourceVersion) == "" {
				return false
			}
			return slices.Equal(a, []string{"replace", "-f", "-"})
		}
		return slices.Equal(a, []string{"replace", "--dry-run=server", "-f", "-", "-o", "yaml"})
	}
	if w.Operation == "delete" {
		var opts deleteOptions
		if len(a) != 5 || a[0] != "delete" || a[1] != "--raw" || !objectPath.MatchString(a[2]) || a[3] != "-f" || a[4] != "-" || len(w.Input) > 1024 || json.Unmarshal([]byte(w.Input), &opts) != nil {
			return false
		}
		return opts.Kind == "DeleteOptions" && opts.APIVersion == "v1" && opts.PropagationPolicy == "Background" && strings.TrimSpace(opts.Preconditions.UID) != "" && (opts.GracePeriodSeconds == nil || *opts.GracePeriodSeconds == 0)
	}
	if w.Operation == "create" && len(a) == 5 && a[0] == "create" && a[1] == "--raw" && a[3] == "-f" && a[4] == "-" {
		var ev struct {
			Kind, APIVersion string
			Metadata         struct{ Namespace, Name string }
			DeleteOptions    struct{ Preconditions struct{ UID string } }
		}
		if len(w.Input) > 2048 || json.Unmarshal([]byte(w.Input), &ev) != nil {
			return false
		}
		return ev.Kind == "Eviction" && ev.APIVersion == "policy/v1" && ev.DeleteOptions.Preconditions.UID != "" && resourceIdentifier.MatchString(ev.Metadata.Namespace) && resourceIdentifier.MatchString(ev.Metadata.Name) && a[2] == "/api/v1/namespaces/"+ev.Metadata.Namespace+"/pods/"+ev.Metadata.Name+"/eviction"
	}
	if w.Operation == "create" && slices.Equal(a, []string{"create", "-f", "-"}) {
		var job struct {
			Kind, APIVersion string
			Metadata         struct{ OwnerReferences []struct{ UID, Kind string } }
		}
		if len(w.Input) > 5<<20 || json.Unmarshal([]byte(w.Input), &job) != nil {
			return false
		}
		owners := job.Metadata.OwnerReferences
		return job.Kind == "Job" && job.APIVersion == "batch/v1" && len(owners) == 1 && owners[0].UID != "" && owners[0].Kind == "CronJob"
	}
	if w.Operation == "patch" && w.Input == "" && a[0] == "patch" {
		if len(a) != 6 && len(a) != 8 {
			return false
		}
		if !resourceIdentifier.MatchString(a[1]) || !resourceIdentifier.MatchString(a[2]) || a[3] != "--type=merge" || a[4] != "-p" || (len(a) == 8 && (a[6] != "-n" || !resourceIdentifier.MatchString(a[7]))) {
			return false
		}
		var patch struct {
			Metadata struct{ UID, ResourceVersion string }
		}
		return json.Unmarshal([]byte(a[5]), &patch) == nil && patch.Metadata.UID != "" && patch.Metadata.ResourceVersion != ""
	}
	if w.Input != "" || a[0] != w.Operation {
		return false
	}
	for _, arg := range a[1:] {
		if arg == "" || strings.ContainsAny(arg, "\x00\r\n") {
			return false
		}
		if strings.HasPrefix(arg, "-") && !slices.Contains([]string{"-n", "-o", "--force", "--wait=false", "--grace-period=0", "--overwrite", "--ignore-daemonsets", "--delete-emptydir-data", "--timeout=300s"}, arg) && !strings.HasPrefix(arg, "--resource-version=") && !strings.HasPrefix(arg, "--replicas=") && !strings.HasPrefix(arg, "--from=cronjob/") {
			return false
		}
	}
	switch w.Operation {
	case "scale":
		return len(a) >= 4 && strings.HasPrefix(a[2], "--replicas=") && strings.HasPrefix(a[len(a)-1], "--resource-version=") && len(a[len(a)-1]) > len("--resource-version=")
	}
	return false
}

// Only return structural paths from validation diagnostics. In particular,
// never echo object names, rejected values, Secret keys or raw input lines.
var manifestField = regexp.MustCompile(`(?:^|[[:space:]"'])(spec(?:\.[a-zA-Z][a-zA-Z0-9]{0,48}(?:\[[0-9]{1,6}\])?){1,12}|metadata\.(?:name|namespace|resourceVersion|uid|labels|annotations))(?::|["'])`)

func manifestFailure(message string) string {
	lower := strings.ToLower(message)
	for _, category := range []string{"Forbidden", "Unauthorized", "Conflict", "NotFound", "unknown field", "immutable", "Required value", "Invalid", "error validating", "error parsing", "strict decoding error"} {
		if !strings.Contains(lower, strings.ToLower(category)) {
			continue
		}
		if field := manifestField.FindStringSubmatch(message); len(field) > 1 {
			return category + " (" + field[1] + ")"
		}
		return category
	}
	return ""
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
		if w.Operation == "delete" && strings.Contains(message, "(Conflict)") {
			result.Code = "CONFLICT"
		}
		if w.Operation == "create" && w.Args[1] == "--raw" && result.Code != "WRITE_OUTCOME_UNKNOWN" {
			if strings.Contains(message, "TooManyRequests") || strings.Contains(message, "disruption budget") {
				result.Code = "TOO_MANY_REQUESTS"
			}
			if strings.Contains(message, "(NotFound)") {
				result.Code = "NOT_FOUND"
			}
		}
		if w.Input == "" {
			result.Stderr = message
		} else {
			result.Stdout = ""
			if w.Operation == "dry-run" || w.Operation == "replace" {
				result.Stderr = manifestFailure(message)
			}
		}
	}
	// Raw DELETE may return the entire deleted object, including Secret values.
	if w.Operation == "delete" {
		result.Stdout = ""
	}
	return result
}
