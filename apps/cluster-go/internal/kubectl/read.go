package kubectl

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"slices"
	"strings"
	"time"
)

type Read struct {
	Args                []string
	Executable, NoProxy string
	Limit, Seconds      int
}
type flushWriter struct{ http.ResponseWriter }

func (w flushWriter) Write(p []byte) (int, error) {
	n, err := w.ResponseWriter.Write(p)
	if err == nil {
		err = http.NewResponseController(w.ResponseWriter).Flush()
	}
	return n, err
}

func (in Read) Serve(parent context.Context, w http.ResponseWriter, profile string) {
	a := in.Args
	if len(a) > 0 && a[0] == "--request-timeout=20s" {
		a = a[1:]
	}
	if len(a) < 2 || !slices.Contains([]string{"get", "logs", "top", "api-resources", "auth"}, a[0]) || in.Executable == "" {
		w.WriteHeader(400)
		return
	}
	watch := a[0] == "get" && slices.Contains(a, "--watch-only=true")
	stream := watch || a[0] == "logs" && slices.Contains(a, "-f")
	args := []string{"--kubeconfig", profile}
	var ctx context.Context
	var cancel context.CancelFunc
	if stream {
		ctx, cancel = context.WithCancel(parent)
		_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
	} else {
		if in.Limit <= 0 || in.Limit > 64<<20 || in.Seconds <= 0 || in.Seconds > 90 {
			w.WriteHeader(400)
			return
		}
		timeout := time.Duration(in.Seconds) * time.Second
		_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(timeout + 3*time.Second))
		ctx, cancel = context.WithTimeout(parent, timeout)
		if len(a) == len(in.Args) {
			args = append(args, fmt.Sprintf("--request-timeout=%ds", max(5, in.Seconds-5)))
		}
	}
	defer cancel()
	cmd := exec.CommandContext(ctx, in.Executable, append(args, in.Args...)...)
	configureCancellation(cmd)
	cmd.WaitDelay = time.Second
	cmd.Env = append(os.Environ(), "NO_PROXY="+in.NoProxy, "no_proxy="+in.NoProxy)
	w.Header().Set("Content-Type", "application/octet-stream")
	if stream {
		pipe, err := cmd.StdoutPipe()
		if err == nil {
			err = cmd.Start()
		}
		if err != nil {
			if errors.Is(err, exec.ErrNotFound) || errors.Is(err, fs.ErrNotExist) {
				w.Header().Set("X-KubeDeck-Error-Code", "KUBECTL_NOT_FOUND")
			}
			w.WriteHeader(502)
			return
		}
		out := flushWriter{w}
		_ = http.NewResponseController(w).Flush()
		if watch {
			dec := json.NewDecoder(pipe)
			enc := json.NewEncoder(out)
			for {
				var e struct {
					Type   string
					Object struct {
						Metadata struct{ Name, Namespace string }
					}
				}
				if dec.Decode(&e) != nil || e.Type == "ERROR" {
					break
				}
				if enc.Encode(map[string]string{"eventType": e.Type, "namespace": e.Object.Metadata.Namespace, "name": e.Object.Metadata.Name}) != nil {
					break
				}
			}
		} else {
			_, err = io.Copy(out, pipe)
			if err == nil {
				// Headers have already been sent. A failed follow must not look like clean EOF.
				if cmd.Wait() != nil && ctx.Err() == nil {
					panic(http.ErrAbortHandler)
				}
				return
			}
		}
		cancel()
		pipe.Close()
		cmd.Wait()
		return
	}
	budget := &outputBudget{left: in.Limit, cancel: cancel}
	out, stderr := boundedOutput{budget: budget}, boundedOutput{budget: budget}
	cmd.Stdout, cmd.Stderr = &out, &stderr
	err := cmd.Run()
	if err == nil {
		w.Write(out.body.Bytes())
		return
	}
	code := "KUBECTL_COMMAND_FAILED"
	switch {
	case budget.exceeded:
		code = "OUTPUT_TOO_LARGE"
	case ctx.Err() != nil:
		code = "TIMEOUT"
	case errors.Is(err, exec.ErrNotFound) || errors.Is(err, fs.ErrNotExist):
		code = "KUBECTL_NOT_FOUND"
	}
	w.Header().Set("X-KubeDeck-Error-Code", code)
	w.WriteHeader(502)
	if !strings.Contains(strings.Join(a, " "), "secret") {
		w.Write(stderr.body.Bytes()[:min(12000, stderr.body.Len())])
	}
}
