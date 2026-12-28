import { ArrowDownLeft, X } from "lucide-react";
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { PodLogsApi } from "../api/contracts";
import { type LogPreferences, usePodDrawerLogs } from "../hooks/usePodDrawerLogs";
import type { ErrorInfo } from "../types";
import type { DetachedWindow } from "../utils/detachedWindow";
import { LogBudget } from "../utils/logBudget";
import { logText } from "../utils/logHistory";
import type { ResourceWorkspaceTab } from "../utils/workspaceTabs";
import { ErrorPanel } from "./ErrorPanel";
import { LogsTab } from "./LogsTab";
import { downloadTextFile, initContainerNames, logContainerNames } from "./podDrawerHelpers";

interface Props {
  budget?: LogBudget;
  connected?: boolean;
  api: PodLogsApi;
  target: ResourceWorkspaceTab;
  dock?: HTMLDivElement;
  popup?: DetachedWindow;
  t: (key: string) => string;
  title: string;
  detachFailed: boolean;
  returnFailed: boolean;
  onDetach?: () => void;
  onReturn?: () => void;
  onClose: () => void;
  preferences?: LogPreferences;
  onPreferencesChange: (value: LogPreferences) => void;
}

export function LogSession({ connected, budget, api, target, dock, popup, t, title, detachFailed, returnFailed, onDetach, onReturn, onClose, preferences, onPreferencesChange }: Props) {
  const [host] = useState(() => {
    const element = document.createElement("div");
    element.className = "log-session";
    return element;
  });
  const [session] = useState(() => (budget ?? new LogBudget()).session());
  const content = useSyncExternalStore(session.subscribe, session.read);
  const [error, setError] = useState<ErrorInfo | null>(null);
  const [copied, setCopied] = useState(false);
  const { clusterId, resource, row } = target;
  const deployment = resource.split(".")[0] === "deployments";
  useLayoutEffect(() => {
    if (popup) popup.document.title = title;
  }, [popup, title]);
  const logs = usePodDrawerLogs({
    connected,
    api,
    clusterId,
    pod: row,
    resource,
    tab: dock || popup ? "logs" : "summary",
    currentObjectKey: target.id,
    isDeploymentResource: deployment,
    setContent: session.write,
    setError,
    preferences,
  });

  useLayoutEffect(() => {
    if (dock && !popup) onPreferencesChange({ tail: logs.logsTail, previous: logs.logsPrevious, timestamps: logs.logsTimestamps });
  }, [dock, popup, logs.logsTail, logs.logsPrevious, logs.logsTimestamps, onPreferencesChange]);

  // Move the portal container, keeping the viewer's React state and its live
  // log request. Browsers can reset scroll offsets when adopting the DOM.
  useLayoutEffect(() => {
    const destination = popup?.document.body ?? dock;
    if (!destination || host.parentElement === destination) return;
    const output = host.querySelector(".logs-output");
    const top = output?.scrollTop ?? 0;
    const left = output?.scrollLeft ?? 0;
    destination.appendChild(host);
    if (!output) return;
    output.scrollTop = top;
    output.scrollLeft = left;
    if (!popup || (output.scrollTop === top && output.scrollLeft === left)) return;
    const initialTop = output.scrollTop;
    const initialLeft = output.scrollLeft;
    let moved = false;
    void popup.stylesReady.then(() => {
      if (moved || output.scrollTop !== initialTop || output.scrollLeft !== initialLeft) return;
      output.scrollTop = top;
      output.scrollLeft = left;
    });
    return () => {
      moved = true;
    };
  }, [dock, host, popup]);
  useLayoutEffect(() => () => host.remove(), [host]);
  useEffect(() => () => popup?.close(), [popup]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copyLogs() {
    const clipboard = host.ownerDocument.defaultView?.navigator.clipboard;
    if (!clipboard) return;
    try {
      await clipboard.writeText(logText(content));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const save = (filename: string, text: string) => downloadTextFile(filename, text, host.ownerDocument);

  return createPortal(
    <>
      {popup ? (
        <header className="detached-logs-header">
          <strong title={title}>{title}</strong>
          <button type="button" className="icon-button" onClick={onReturn} title={t("logs.attach")} aria-label={t("logs.attach")}>
            <ArrowDownLeft size={16} />
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={() => {
              logs.setLogsFollow(false);
              onClose();
            }}
            title={t("logs.closeWindow")}
            aria-label={t("logs.closeWindow")}
          >
            <X size={16} />
          </button>
        </header>
      ) : null}
      {detachFailed || (popup && returnFailed) ? (
        <p className="logs-window-error" role="alert">
          {t(popup ? "logs.returnFailed" : "logs.detachFailed")}
        </p>
      ) : null}
      {logs.paused ? (
        <p className="muted" role="status">
          {t(connected === false ? "logs.disconnected" : "logs.pausedAfterDisconnect")}
        </p>
      ) : null}
      {copied ? (
        <span className="muted" role="status">
          {t("common.copied")}
        </span>
      ) : null}
      <ErrorPanel error={error} copyLabel={t("error.copy")} t={t} />
      <ErrorPanel error={logs.downloadError} title={t(deployment ? "logs.fullDeployment" : "logs.fullPod")} copyLabel={t("error.copy")} t={t} />
      <LogsTab
        connected={connected}
        content={content}
        loading={logs.logsLoading}
        query={logs.logsQuery}
        onQueryChange={logs.setLogsQuery}
        filterMatches={logs.logsFilterMatches}
        onFilterMatchesChange={logs.setLogsFilterMatches}
        tail={logs.logsTail}
        onTailChange={logs.setLogsTail}
        previous={logs.logsPrevious}
        onPreviousChange={logs.setLogsPrevious}
        timestamps={logs.logsTimestamps}
        onTimestampsChange={logs.setLogsTimestamps}
        follow={logs.logsFollow}
        reconnecting={logs.reconnecting}
        onFollowChange={logs.setLogsFollow}
        containers={deployment ? logs.deploymentLogContainers : logContainerNames(row)}
        initContainers={deployment ? [] : initContainerNames(row)}
        selectedContainer={deployment ? logs.logsContainer : logs.podLogsContainer}
        onContainerChange={logs.setLogsContainer}
        allowAllContainers={deployment}
        targetPods={deployment ? logs.deploymentLogPods : []}
        selectedTargetPod={logs.logsPodFilter}
        onTargetPodChange={logs.setLogsPodFilter}
        deploymentLogs={deployment}
        onRefresh={logs.refreshLogs}
        refreshFailed={Boolean(error)}
        t={t}
        onCopy={copyLogs}
        downloadLoading={logs.logsDownloadLoading}
        onDownloadVisible={(visibleText) => save(`${row.name}.visible.log`, visibleText)}
        onDownloadFull={() => logs.downloadFullLogs(save)}
        onDetach={onDetach}
      />
    </>,
    host,
  );
}
