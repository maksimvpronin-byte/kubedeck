package podexec

import (
	"bufio"
	"context"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
	"time"

	core "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
	wire "k8s.io/apimachinery/pkg/util/httpstream/spdy"

	"k8s.io/apimachinery/pkg/util/httpstream"
	protocol "k8s.io/apimachinery/pkg/util/remotecommand"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/remotecommand"
	"k8s.io/client-go/util/exec"
)

// The stock SPDY round tripper blocks reading upgrade headers even after
// cancellation. Keep ownership of this single dial until the executor returns.
type statusUpgrade struct {
	dialer *wire.SpdyRoundTripper
	socket net.Conn
	seen   atomic.Bool
}

func (u *statusUpgrade) RoundTrip(req *http.Request) (*http.Response, error) {
	req = req.Clone(req.Context())
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Upgrade", wire.HeaderSpdy31)
	conn, err := u.dialer.Dial(req)
	if err != nil {
		return nil, err
	}
	u.socket = conn
	context.AfterFunc(req.Context(), func() { conn.Close() })
	return http.ReadResponse(bufio.NewReader(conn), req)
}

type statusConnection struct {
	httpstream.Connection
	seen *atomic.Bool
}
type statusStream struct {
	httpstream.Stream
	seen *atomic.Bool
	size int
}

func (u *statusUpgrade) NewConnection(r *http.Response) (httpstream.Connection, error) {
	if r.StatusCode != 101 {
		return nil, apierrors.NewGenericServerResponse(r.StatusCode, "create", schema.GroupResource{Resource: "pods"}, "", "", 0, false)
	}
	version := r.Header.Get(httpstream.HeaderProtocolVersion)
	if !strings.EqualFold(r.Header.Get("Upgrade"), wire.HeaderSpdy31) || (version != protocol.StreamProtocolV4Name && version != protocol.StreamProtocolV5Name) {
		return nil, ErrUnknown
	}
	c, err := wire.NewClientConnectionWithPings(u.socket, 5*time.Second)
	if err != nil {
		return nil, err
	}
	return statusConnection{c, &u.seen}, nil
}
func (c statusConnection) CreateStream(h http.Header) (httpstream.Stream, error) {
	s, err := c.Connection.CreateStream(h)
	if err == nil && h.Get(core.StreamType) == core.StreamTypeError {
		return &statusStream{Stream: s, seen: c.seen}, nil
	}
	return s, err
}
func (s *statusStream) Read(p []byte) (int, error) {
	n, err := s.Stream.Read(p)
	s.size += n
	if s.size > 65536 {
		return 0, ErrUnknown
	}
	if n > 0 {
		s.seen.Store(true)
	}
	return n, err
}
func (o *output) spdy(ctx context.Context, cfg *rest.Config, endpoint *url.URL) (int, error) {
	err := streamSPDY(ctx, cfg, endpoint, remotecommand.StreamOptions{Stdout: channel{o, &o.stdout}, Stderr: channel{o, &o.stderr}})
	var exit exec.ExitError
	if errors.As(err, &exit) {
		return exit.ExitStatus(), nil
	}

	return 0, err
}

func streamSPDY(ctx context.Context, cfg *rest.Config, endpoint *url.URL, opts remotecommand.StreamOptions) error {
	tlsConfig, err := rest.TLSConfigFor(cfg)
	if err != nil {
		return err
	}
	proxy := cfg.Proxy
	if proxy == nil {
		proxy = http.ProxyFromEnvironment
	}
	dialer, err := wire.NewRoundTripperWithProxy(tlsConfig, proxy)
	if err != nil {
		return err
	}
	u := &statusUpgrade{dialer: dialer}
	defer func() {
		if u.socket != nil {
			u.socket.Close()
		}
	}()
	rt, err := rest.HTTPWrappersForConfig(cfg, u)
	if err != nil {
		return err
	}
	executor, err := remotecommand.NewSPDYExecutorRejectRedirects(rt, u, "POST", endpoint)
	if err != nil {
		return err
	}

	err = executor.StreamWithContext(ctx, opts)
	if err == nil && !u.seen.Load() {
		return ErrUnknown
	}
	return err
}
