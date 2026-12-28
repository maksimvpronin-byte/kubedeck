import { ExternalLink } from "lucide-react";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { defaultLogLimits, type LogLimits } from "../../shared/logLimits";
import type { PodLogsApi } from "../api/contracts";
import type { LogPreferences } from "../hooks/usePodDrawerLogs";
import type { Cluster } from "../types";
import { type DetachedWindow, openDetachedWindow } from "../utils/detachedWindow";
import { LogBudget } from "../utils/logBudget";
import type { ResourceWorkspaceTab } from "../utils/workspaceTabs";

const LogSession = lazy(() => import("./LogSession").then((module) => ({ default: module.LogSession })));

export interface LogDock {
  element: HTMLDivElement | null;
  target: ResourceWorkspaceTab;
}

interface Props {
  limits?: LogLimits;
  api: PodLogsApi;
  dock: LogDock | null;
  clusters: Cluster[];
  connectedClusterIds?: string[];
  t: (key: string) => string;
  onOpenResource: (target: ResourceWorkspaceTab, signal: AbortSignal, onOpened: (opened: boolean) => void) => void;
}

interface DetachedLogs {
  target: ResourceWorkspaceTab;
  window: DetachedWindow;
  lifetime: AbortController;
}

export function LogWorkspace({ limits = defaultLogLimits, api, dock, clusters, connectedClusterIds, t, onOpenResource }: Props) {
  const [budget] = useState(() => new LogBudget(limits));
  useLayoutEffect(() => budget.configure(limits), [budget, limits]);
  const [windows, setWindows] = useState<DetachedLogs[]>([]);
  const [returning, setReturning] = useState<string | null>(null);
  const [failedReturn, setFailedReturn] = useState<string | null>(null);
  const [failedDetach, setFailedDetach] = useState<string | null>(null);
  const [lastDockedId, setLastDockedId] = useState<string | null>(null);
  const preferences = useRef<LogPreferences | undefined>(undefined);
  const available = useMemo(() => windows.filter(({ target }) => clusters.some(({ id }) => id === target.clusterId)), [windows, clusters]);
  const dockTarget = dock?.target;
  const dockId = dock?.element ? dock.target.id : null;
  const canDetach = Boolean(window.kubedeck?.detachedWindowAction);

  useLayoutEffect(() => {
    if (dockId) setLastDockedId(dockId);
    else if (lastDockedId !== dockTarget?.id) setLastDockedId(null);
    if (!dockTarget) preferences.current = undefined;
  }, [dockId, dockTarget?.id, lastDockedId]);

  useEffect(() => {
    if (available.length !== windows.length) setWindows(available);
  }, [available, windows.length]);

  useLayoutEffect(() => {
    if (returning && returning === dockId) {
      closeWindow(returning);
    }
  }, [returning, dockId, windows]);

  function returnToDrawer(entry: DetachedLogs) {
    const id = entry.target.id;
    setFailedReturn(null);
    if (id === dockId) {
      closeWindow(id);
      return;
    }
    entry.window.focusMain();
    onOpenResource(entry.target, entry.lifetime.signal, (opened) => {
      if (opened) setReturning(id);
      else setFailedReturn(id);
    });
  }

  useLayoutEffect(
    () =>
      window.kubedeck?.onReturnDetachedWindow?.((name) => {
        const entry = available.find((item) => item.window.name === name);
        if (entry) returnToDrawer(entry);
      }),
    [available, dockId, onOpenResource],
  );

  function detach(target: ResourceWorkspaceTab) {
    const popup = openDetachedWindow(titleFor(target, t), "logs");
    setFailedDetach(popup ? null : target.id);
    if (!popup) return;
    const lifetime = new AbortController();
    const ownedWindow = {
      ...popup,
      close: () => {
        lifetime.abort();
        popup.close();
      },
    };
    setWindows((current) => [...current, { target, window: ownedWindow, lifetime }]);
  }

  function closeWindow(id: string) {
    windows.find(({ target }) => target.id === id)?.lifetime.abort();
    setReturning((current) => (current === id ? null : current));
    setWindows((current) => current.filter(({ target }) => target.id !== id));
  }

  const detachedDock = available.find(({ target }) => target.id === dockTarget?.id);
  const targets = available.map(({ target }) => target);
  if (dockTarget && !detachedDock && (dockId || lastDockedId === dockTarget.id)) targets.push(dockTarget);

  return (
    <Suspense fallback={null}>
      {dock?.element && detachedDock
        ? createPortal(
            <button type="button" className="secondary-btn" onClick={detachedDock.window.focus}>
              <ExternalLink size={15} />
              {t("logs.showWindow")}
            </button>,
            dock.element,
          )
        : null}
      {targets.map((target) => {
        const entry = available.find((item) => item.target.id === target.id);
        const popup = entry?.window;
        const name = clusters.find((cluster) => cluster.id === target.clusterId)?.displayName;
        const title = titleFor(name ? { ...target, clusterName: name } : target, t);
        return (
          <LogSession
            connected={connectedClusterIds?.includes(target.clusterId)}
            budget={budget}
            key={target.id}
            api={api}
            target={target}
            dock={target.id === dockId ? (dock?.element ?? undefined) : undefined}
            popup={popup}
            t={t}
            detachFailed={failedDetach === target.id}
            onDetach={!popup && canDetach ? () => detach(target) : undefined}
            preferences={preferences.current}
            onPreferencesChange={(value) => {
              preferences.current = value;
            }}
            onClose={() => closeWindow(target.id)}
            title={title}
            returnFailed={failedReturn === target.id}
            onReturn={entry ? () => returnToDrawer(entry) : undefined}
          />
        );
      })}
    </Suspense>
  );
}

function titleFor(target: ResourceWorkspaceTab, t: Props["t"]) {
  return `${t("drawer.logs")} · ${target.clusterName} · ${target.namespace}/${target.row.name}`;
}
