import type { FitAddon } from "@xterm/addon-fit";
import type { Terminal as XTerm } from "@xterm/xterm";

export type TerminalSize = { cols: number; rows: number };

export function disconnectTerminal(socketRef: { current: WebSocket | null }, setConnected: (value: boolean) => void, setStatus: (value: string) => void, setConnecting?: (value: boolean) => void) {
  const socket = socketRef.current;
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: "close" }));
    socket.close();
  } else if (socket) {
    socket.close();
  }
  socketRef.current = null;
  setConnected(false);
  setConnecting?.(false);
  setStatus("Disconnected");
}

export function terminalStatusClass(status: string, connected: boolean, connecting: boolean) {
  if (connected) return "terminal-status connected";
  if (connecting) return "terminal-status connecting";
  if (/error/i.test(status)) return "terminal-status error";
  return "terminal-status";
}

export function sendTerminalResizeIfChanged(socket: WebSocket | null, terminal: XTerm, lastSizeRef: { current: TerminalSize | null }) {
  if (socket?.readyState !== WebSocket.OPEN) return;
  const cols = terminal.cols;
  const rows = terminal.rows;
  if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols <= 0 || rows <= 0) return;
  const lastSize = lastSizeRef.current;
  if (lastSize && lastSize.cols === cols && lastSize.rows === rows) return;
  lastSizeRef.current = { cols, rows };
  socket.send(JSON.stringify({ type: "resize", cols, rows }));
}

export function fitAndResizeTerminal(fit: FitAddon, socket: WebSocket | null, terminal: XTerm, lastSizeRef: { current: TerminalSize | null }) {
  try {
    fit.fit();
    sendTerminalResizeIfChanged(socket, terminal, lastSizeRef);
  } catch {
    // xterm can briefly report an invalid viewport while its panel is resizing/closing.
  }
}

// Right-click pastes, as in PuTTY and the Windows console; a selection is
// already copied as it is made. The text goes through xterm's own paste, the
// path Ctrl+V takes, so bracketed paste and line endings are handled the same
// and the input reaches the session through onData alone.
export function pasteOnRightClick(
  terminal: XTerm,
  host: HTMLElement,
  socketRef: { readonly current: WebSocket | null },
  readClipboard: () => Promise<string> = () => window.kubedeck.readClipboardText(),
) {
  let disposed = false;
  const onContextMenu = (event: MouseEvent) => {
    event.preventDefault();
    const socket = socketRef.current;
    terminal.focus();
    if (!socket || socket.readyState !== socket.OPEN) return;
    readClipboard().then(
      (text) => {
        // xterm forwards input to the current socket, which may have changed during IPC.
        if (text && !disposed && socketRef.current === socket && socket.readyState === socket.OPEN) terminal.paste(text);
      },
      () => undefined,
    );
  };
  host.addEventListener("contextmenu", onContextMenu);
  return () => {
    disposed = true;
    host.removeEventListener("contextmenu", onContextMenu);
  };
}

export function copyTerminalSelection(terminal: XTerm | null, lastCopiedRef?: { current: string }, force = false) {
  const selection = terminal?.getSelection();
  if (!selection || (!force && selection === lastCopiedRef?.current)) return;
  if (lastCopiedRef) lastCopiedRef.current = selection;
  const clipboard = terminal?.element?.ownerDocument.defaultView?.navigator.clipboard;
  clipboard?.writeText(selection).catch(() => undefined);
}
