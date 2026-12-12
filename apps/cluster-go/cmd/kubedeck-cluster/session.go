package main

import (
	"context"
	ws "github.com/gorilla/websocket"
	"k8s.io/client-go/tools/remotecommand"
	"kubedeck/cluster-go/internal/cluster"
	"kubedeck/cluster-go/internal/podexec"
	"net/http"
	"os"
	"time"
)

func (registry *clusterRegistry) session(w http.ResponseWriter, r *http.Request) {
	registry.mu.Lock()
	entry, ok := registry.clients[r.URL.Query().Get("generation")]
	registry.mu.Unlock()
	if !ok || entry.client == nil || entry.lifetime.Err() != nil {
		http.Error(w, "Unavailable", 410)
		return
	}
	upgrader := ws.Upgrader{}
	socket, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer socket.Close()
	socket.SetReadLimit(512 << 10)
	socket.SetReadDeadline(time.Now().Add(10 * time.Second))
	ctx, cancel := context.WithCancel(entry.lifetime)
	defer cancel()
	stop := context.AfterFunc(ctx, func() { socket.Close() })
	defer stop()
	if r.URL.Path == "/forward" {
		forward(ctx, socket, entry)
		return
	}
	var input struct {
		podexec.Request
		Cols, Rows uint16
	}
	if socket.ReadJSON(&input) != nil {
		return
	}
	socket.SetReadDeadline(time.Time{})
	term := &podexec.Terminal{Socket: socket, Sizes: make(chan remotecommand.TerminalSize, 1)}
	term.Sizes <- remotecommand.TerminalSize{Width: input.Cols, Height: input.Rows}
	err = entry.client.Terminal(ctx, input.Request, term)
	code := 1000
	if err != nil {
		code = 1011
	}
	socket.WriteControl(ws.CloseMessage, ws.FormatCloseMessage(code, ""), time.Now().Add(time.Second))
}

func forward(ctx context.Context, socket *ws.Conn, entry registeredCluster) {
	var in cluster.Forward
	if socket.ReadJSON(&in) != nil || in.RemotePort == 0 {
		return
	}
	socket.SetReadDeadline(time.Time{})
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() { socket.ReadMessage(); cancel() }()
	ready := make(chan uint16)
	done := make(chan error, 1)
	go func() { done <- entry.client.Forward(ctx, in, ready) }()
	select {
	case port := <-ready:
		if socket.WriteJSON(map[string]int{"pid": os.Getpid(), "port": int(port)}) != nil {
			return
		}
		<-done
	case err := <-done:
		if err == cluster.ErrNoPod {
			socket.WriteMessage(ws.TextMessage, []byte("no ready pod or TCP port"))
		}
	}
}
