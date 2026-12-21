// Package podexec performs a single non-TTY exec. Only an explicit pre-upgrade
// rejection may switch protocols; a lost result must never replay a command.
package podexec

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"

	ws "github.com/gorilla/websocket"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/httpstream"
	protocol "k8s.io/apimachinery/pkg/util/remotecommand"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/transport/websocket"
)

type Request struct{ Namespace, Name, Container, Shell, Command, UID string }
type Result struct {
	Stdout     string `json:"stdout"`
	Stderr     string `json:"stderr"`
	ReturnCode int    `json:"returnCode"`
}

var ErrUnknown = errors.New("exec outcome unknown")
var ErrLimit = errors.New("exec output limit exceeded")

const maxOutput = 16 << 20

type output struct {
	sync.Mutex
	stdout, stderr bytes.Buffer
	cancel         context.CancelFunc
	exceeded       bool
}
type channel struct {
	o   *output
	dst *bytes.Buffer
}

func (w channel) Write(p []byte) (int, error) {
	o := w.o
	o.Lock()
	defer o.Unlock()
	if o.stdout.Len()+o.stderr.Len()+len(p) > maxOutput {
		o.exceeded = true
		o.cancel()
		return 0, ErrLimit
	}
	return w.dst.Write(p)
}

func Run(parent context.Context, cfg *rest.Config, endpoint *url.URL, in Request) (Result, error) {
	q := endpoint.Query()
	for _, arg := range []string{in.Shell, "-lc", in.Command} {
		q.Add("command", arg)
	}
	q.Set("stdout", "true")
	q.Set("stderr", "true")
	if in.Container != "" {
		q.Set("container", in.Container)
	}
	endpoint.RawQuery = q.Encode()
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	o := &output{cancel: cancel}
	code, err := o.run(ctx, cfg, endpoint)
	o.Lock()
	defer o.Unlock()
	if o.exceeded {
		return Result{}, ErrLimit
	}
	if err != nil {
		return Result{}, err
	}
	return Result{o.stdout.String(), o.stderr.String(), code}, nil
}

// The transport wraps structured Kubernetes errors and plain proxy responses differently.
func upgradeStatus(err error) int {
	var u *httpstream.UpgradeFailureError
	if !errors.As(err, &u) {
		return 0
	}
	var status *apierrors.StatusError
	if errors.As(u.Cause, &status) {
		return int(status.ErrStatus.Code)
	}
	if errors.Is(u.Cause, ws.ErrBadHandshake) {
		s, ok := strings.CutPrefix(u.Cause.Error(), ws.ErrBadHandshake.Error()+" (")
		if ok && len(s) > 3 && s[3] == ' ' {
			n, _ := strconv.Atoi(s[:3])
			return n
		}
	}
	return 0
}

func (o *output) run(ctx context.Context, cfg *rest.Config, endpoint *url.URL) (int, error) {
	rt, holder, err := websocket.RoundTripperFor(cfg)
	if err != nil {
		return 0, err
	}
	req, err := http.NewRequestWithContext(ctx, "GET", endpoint.String(), nil)
	if err != nil {
		return 0, err
	}
	conn, err := websocket.Negotiate(rt, holder, req, protocol.StreamProtocolV5Name)
	if err != nil {
		switch upgradeStatus(err) {
		case 405, 426:
			if ctx.Err() == nil {
				return o.spdy(ctx, cfg, endpoint)
			}
		case 401, 403, 404:
			return 0, apierrors.NewGenericServerResponse(upgradeStatus(err), "get", schema.GroupResource{Resource: "pods"}, "", "", 0, false)
		}
		return 0, ErrUnknown
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	// Require an explicit Kubernetes Status. A clean socket EOF alone is
	// insufficient evidence of successful execution for a mutating command.
	for {
		kind, r, err := conn.NextReader()
		if err != nil || kind != ws.BinaryMessage {
			return 0, ErrUnknown
		}
		var id [1]byte
		if _, err = io.ReadFull(r, id[:]); err != nil {
			return 0, ErrUnknown
		}
		switch id[0] {
		case 1, 2:
			dst := &o.stdout
			if id[0] == 2 {
				dst = &o.stderr
			}
			if _, err = io.Copy(channel{o, dst}, r); err != nil {
				return 0, ErrUnknown
			}
		case 3:
			data, err := io.ReadAll(io.LimitReader(r, 65537))
			if err != nil || len(data) > 65536 {
				return 0, ErrUnknown
			}
			return decodeStatus(data)
		case 255: // v5 stream close
		default:
			return 0, ErrUnknown
		}
	}
}

func decodeStatus(data []byte) (int, error) {
	var s metav1.Status
	if json.Unmarshal(data, &s) != nil {
		return 0, ErrUnknown
	}
	if s.Status == metav1.StatusSuccess {
		return 0, nil
	}
	if s.Status == metav1.StatusFailure && s.Reason == protocol.NonZeroExitCodeReason && s.Details != nil {
		for _, cause := range s.Details.Causes {
			if cause.Type == protocol.ExitCodeCauseType {
				n, err := strconv.ParseUint(cause.Message, 10, 8)
				if err == nil && n > 0 {
					return int(n), nil
				}
			}
		}
	}
	if s.Status == metav1.StatusFailure {
		return 0, &apierrors.StatusError{ErrStatus: s}
	}
	return 0, ErrUnknown
}
