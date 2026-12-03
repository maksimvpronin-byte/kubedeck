import type { FitAddon } from "@xterm/addon-fit";
import type { Terminal } from "@xterm/xterm";
import { type MutableRefObject, type RefObject, useEffect, useRef } from "react";
import { fitAndResizeTerminal, type TerminalSize } from "../utils/xtermSession";
import { terminalThemeFromCss } from "../utils/terminalTheme";

interface Options {
  hostRef: RefObject<HTMLDivElement>;
  terminalRef: RefObject<Terminal>;
  fitRef: RefObject<FitAddon>;
  socketRef: RefObject<WebSocket>;
  lastResizeRef: MutableRefObject<TerminalSize | null>;
  active: boolean;
  targetKey: string;
  terminalDocument?: Document;
}

export function useTerminalViewport({ hostRef, terminalRef, fitRef, socketRef, lastResizeRef, active, targetKey, terminalDocument }: Options) {
  const previousDocument = useRef(terminalDocument);

  useEffect(() => {
    const host = hostRef.current;
    const terminal = terminalRef.current;
    const fit = fitRef.current;
    const view = host?.ownerDocument.defaultView;
    if (!host || !terminal || !fit || !view) return;

    if (previousDocument.current !== terminalDocument) {
      previousDocument.current = terminalDocument;
      // xterm updates its window and pixel-ratio observer when its existing
      // element has been moved into another document.
      terminal.open(host);
      terminal.focus();
    }

    const refreshTheme = () => {
      terminal.options.theme = terminalThemeFromCss();
    };
    window.addEventListener("kubedeck-theme-change", refreshTheme);

    let frame: number | undefined;
    const scheduleResize = () => {
      if (!active || frame !== undefined) return;
      frame = view.requestAnimationFrame(() => {
        frame = undefined;
        const { width, height } = host.getBoundingClientRect();
        if (width > 0 && height > 0) fitAndResizeTerminal(fit, socketRef.current, terminal, lastResizeRef);
      });
    };
    const observer = typeof view.ResizeObserver === "function" ? new view.ResizeObserver(scheduleResize) : null;
    observer?.observe(host);
    view.addEventListener("resize", scheduleResize);
    scheduleResize();

    return () => {
      if (frame !== undefined) view.cancelAnimationFrame(frame);
      observer?.disconnect();
      view.removeEventListener("resize", scheduleResize);
      window.removeEventListener("kubedeck-theme-change", refreshTheme);
    };
  }, [active, fitRef, hostRef, lastResizeRef, socketRef, targetKey, terminalDocument, terminalRef]);
}
