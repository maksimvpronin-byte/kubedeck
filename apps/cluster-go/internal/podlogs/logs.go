// Package podlogs reads finite log responses independently of follow sessions.
package podlogs

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
	"time"

	core "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	typed "k8s.io/client-go/kubernetes/typed/core/v1"
)

var ErrTooLarge = errors.New("pod logs exceed output limit")

type Options struct {
	Pod, Container                              string
	Tail                                        int64
	Previous, Timestamps, Prefix, AllContainers bool
}

func containers(pod *core.Pod, all bool) ([]string, error) {
	var names []string
	for _, c := range pod.Spec.InitContainers {
		names = append(names, c.Name)
	}
	for _, c := range pod.Spec.Containers {
		names = append(names, c.Name)
	}
	for _, c := range pod.Spec.EphemeralContainers {
		names = append(names, c.Name)
	}
	if len(pod.Spec.Containers) == 0 {
		return nil, errors.New("pod has no containers")
	}
	if all {
		return names, nil
	}
	if preferred := pod.Annotations["kubectl.kubernetes.io/default-container"]; preferred != "" && slices.Contains(names, preferred) {
		return []string{preferred}, nil
	}
	return []string{pod.Spec.Containers[0].Name}, nil
}

func Read(ctx context.Context, pods typed.PodInterface, opt Options) ([]byte, error) {
	names, err := Targets(ctx, pods, opt)
	if err != nil {
		return nil, err
	}
	limit := 8 << 20
	opts := core.PodLogOptions{Previous: opt.Previous, Timestamps: opt.Timestamps}
	if opt.Tail == -1 {
		limit = 32 << 20
	} else {
		opts.TailLines = &opt.Tail
	}
	var out bytes.Buffer
	for _, name := range names {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		opts.Container = name
		prefix := ""
		if opt.Prefix {
			prefix = fmt.Sprintf("[pod/%s/%s] ", opt.Pod, name)
		}
		request, cancel := context.WithTimeout(ctx, 20*time.Second)
		body, err := pods.GetLogs(opt.Pod, &opts).Stream(request)
		if err == nil {
			err = appendLog(&out, body, prefix, limit)
			body.Close()
		}
		cancel()
		if err != nil {
			return nil, err
		}
	}
	return out.Bytes(), ctx.Err()
}

// ReadSlice avoids a line-length limit. Prefix only the first fragment.
func appendLog(out *bytes.Buffer, src io.Reader, prefix string, limit int) error {
	reader := bufio.NewReader(src)
	start := true
	for {
		part, err := reader.ReadSlice('\n')
		if len(part) > 0 {
			if start {
				if out.Len()+len(prefix) > limit {
					return ErrTooLarge
				}
				out.WriteString(prefix)
			}
			if out.Len()+len(part) > limit {
				return ErrTooLarge
			}
			out.Write(part)
		}
		if err == io.EOF {
			return nil
		}
		if err != nil && err != bufio.ErrBufferFull {
			return err
		}
		start = err == nil
	}
}

func Targets(ctx context.Context, pods typed.PodInterface, opt Options) ([]string, error) {
	names := []string{opt.Container}
	if opt.Container == "" {
		pod, err := pods.Get(ctx, opt.Pod, metav1.GetOptions{})
		if err != nil {
			return nil, err
		}
		names, err = containers(pod, opt.AllContainers)
		if err != nil {
			return nil, err
		}
	}
	return names, nil
}
