import { LOG_WINDOW_PREFIX, TERMINAL_WINDOW_PREFIX } from "../../shared/detachedWindow";

export interface DetachedWindow {
  name: string;
  document: Document;
  stylesReady: Promise<unknown>;
  focus: () => void;
  focusMain: () => void;
  close: () => void;
}

export function openDetachedWindow(title: string, kind: "terminal" | "logs"): DetachedWindow | null {
  const name = (kind === "terminal" ? TERMINAL_WINDOW_PREFIX : LOG_WINDOW_PREFIX) + window.crypto.randomUUID();
  const popup = window.open("about:blank", name, "popup");
  if (!popup) return null;

  const closeWindow = () => window.kubedeck.detachedWindowAction(name, "close");
  try {
    const target = popup.document;
    target.title = title;
    target.body.classList.add(kind === "terminal" ? "detached-terminal-window" : "detached-logs-window");
    const stylesheetLoads: Promise<void>[] = [];
    for (const style of document.head.querySelectorAll<HTMLStyleElement | HTMLLinkElement>('style, link[rel="stylesheet"]')) {
      const copy = target.importNode(style, true);
      if (copy.tagName === "LINK") {
        (copy as HTMLLinkElement).href = (style as HTMLLinkElement).href;
        stylesheetLoads.push(
          new Promise<void>((resolve) => {
            copy.addEventListener("load", () => resolve(), { once: true });
            copy.addEventListener("error", () => resolve(), { once: true });
          }),
        );
      }
      target.head.appendChild(copy);
    }
    const syncTheme = () => {
      target.documentElement.lang = document.documentElement.lang;
      target.documentElement.dataset.theme = document.documentElement.dataset.theme;
    };
    syncTheme();
    window.addEventListener("kubedeck-theme-change", syncTheme);
    return {
      name,
      document: target,
      stylesReady: Promise.all(stylesheetLoads),
      focus: () => window.kubedeck.detachedWindowAction(name, "focus"),
      focusMain: () => window.kubedeck.detachedWindowAction(name, "focusMain"),
      close: () => {
        window.removeEventListener("kubedeck-theme-change", syncTheme);
        if (kind === "logs") {
          closeWindow();
          return;
        }
        // The terminal DOM is already back in the panel. Let xterm finish any
        // paint it queued on the popup before destroying its document.
        const timeout = window.setTimeout(closeWindow, 100);
        popup.requestAnimationFrame(() => {
          window.clearTimeout(timeout);
          closeWindow();
        });
      },
    };
  } catch {
    closeWindow();
    return null;
  }
}
