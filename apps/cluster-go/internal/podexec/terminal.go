package podexec

import (
	"context"
	ws "github.com/gorilla/websocket"
	"io"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/remotecommand"
	"net/url"
	"sync"
	"time"
)

type Terminal struct {
	Socket *ws.Conn
	Sizes  chan remotecommand.TerminalSize
	ready  sync.Once
	mu     sync.Mutex
}

func (t *Terminal) send(kind int, data []byte) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.Socket.SetWriteDeadline(time.Now().Add(10 * time.Second))
	return t.Socket.WriteMessage(kind, data)
}
func (t *Terminal) connected() {
	t.ready.Do(func() {
		if t.send(ws.TextMessage, []byte("ready")) != nil {
			t.Socket.Close()
		}
	})
}
func (t *Terminal) Write(p []byte) (int, error) {
	t.connected()
	if err := t.send(ws.BinaryMessage, p); err != nil {
		return 0, err
	}
	return len(p), nil
}
func (t *Terminal) Next() *remotecommand.TerminalSize {
	t.connected()
	size, ok := <-t.Sizes
	if !ok {
		return nil
	}
	return &size
}
func (t *Terminal) Run(parent context.Context, cfg *rest.Config, endpoint *url.URL) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	reader, writer := io.Pipe()
	defer reader.Close()
	stop := context.AfterFunc(ctx, func() { t.Socket.Close(); writer.Close() })
	defer stop()
	go func() {
		defer cancel()
		defer close(t.Sizes)
		defer writer.Close()
		for {
			var msg struct {
				Type, Data string
				Cols, Rows uint16
			}
			if t.Socket.ReadJSON(&msg) != nil {
				return
			}
			switch msg.Type {
			case "input":
				if _, err := io.WriteString(writer, msg.Data); err != nil {
					return
				}
			case "resize":
				size := remotecommand.TerminalSize{Width: msg.Cols, Height: msg.Rows}
				select {
				case <-t.Sizes:
				default:
				}
				t.Sizes <- size
			default:
				return
			}
		}
	}()
	executor, err := remotecommand.NewWebSocketExecutor(cfg, "GET", endpoint.String())
	if err != nil {
		return err
	}
	opts := remotecommand.StreamOptions{Stdin: reader, Stdout: t, Tty: true, TerminalSizeQueue: t}
	err = executor.StreamWithContext(ctx, opts)
	if status := upgradeStatus(err); (status == 405 || status == 426) && ctx.Err() == nil {
		return streamSPDY(ctx, cfg, endpoint, opts)
	}
	return err
}
