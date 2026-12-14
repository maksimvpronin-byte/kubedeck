import type { Dispatch, SetStateAction } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ApiClient } from "../api";
import type { DrawerTab } from "../components/PodDrawerChrome";
import { defaultLogContainer, downloadTextFile, isAbortError } from "../components/podDrawerHelpers";
import type { ErrorInfo, ResourceRow } from "../types";
import { toErrorInfo } from "../utils/errors";
import { appendLogs, emptyLogs, type LogHistory, logSnapshot } from "../utils/logHistory";

export const LOG_STREAM_RETRY_DELAYS_MS = [1000, 2000, 5000, 10_000, 30_000];

export interface LogPreferences {
  tail: number;
  previous: boolean;
  timestamps: boolean;
}

interface Options {
  api: ApiClient;
  clusterId: string;
  pod: ResourceRow | null;
  resource: string;
  tab: DrawerTab;
  currentObjectKey: string;
  isDeploymentResource: boolean;
  setContent: Dispatch<SetStateAction<LogHistory>>;
  setError: Dispatch<SetStateAction<ErrorInfo | null>>;
  preferences?: LogPreferences;
}

export function usePodDrawerLogs({ api, clusterId, pod, resource, tab, currentObjectKey, isDeploymentResource, setContent, setError, preferences }: Options) {
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsDownloadLoading, setLogsDownloadLoading] = useState(false);
  const [logsTail, setLogsTail] = useState(preferences?.tail ?? 500);
  const [logsPrevious, setLogsPrevious] = useState(preferences?.previous ?? false);
  const [logsTimestamps, setLogsTimestamps] = useState(preferences?.timestamps ?? false);
  const [logsFollow, setLogsFollow] = useState(false);
  const [logsQuery, setLogsQuery] = useState("");
  const [logsFilterMatches, setLogsFilterMatches] = useState(false);
  const [logsRefreshToken, setLogsRefreshToken] = useState(0);
  const [logsContainer, setLogsContainer] = useState("");
  const [logsPodFilter, setLogsPodFilter] = useState("");
  const [deploymentLogPods, setDeploymentLogPods] = useState<string[]>([]);
  const [deploymentLogContainers, setDeploymentLogContainers] = useState<string[]>([]);
  const downloadRef = useRef<AbortController | null>(null);

  const podUid = pod?.uid ? String(pod.uid) : "";
  const podName = pod?.name ?? "";
  const podNamespace = pod ? String(pod.namespace || "_cluster") : "";
  // The stream is keyed by what it reads, never by the row object: every table
  // refresh hands the drawer a new object for the same pod, and a stream keyed
  // by it was torn down and reopened - blanking the tab - on each one.
  // Until a container is picked, the tab reads the one the pod is at - an init
  // step while it initializes, then its first container - and moves on with it.
  const defaultContainer = pod ? defaultLogContainer(pod) : "";
  const streamContainer = logsContainer || defaultContainer;

  // Keep the previous tail during a reconnect to the same source only.
  const source = JSON.stringify([clusterId, resource, podNamespace, podName, podUid, isDeploymentResource ? logsContainer : streamContainer, logsPodFilter, logsPrevious]);
  const activeSource = useRef(source);
  useLayoutEffect(() => {
    if (source === activeSource.current) return;
    activeSource.current = source;
    setContent(emptyLogs);
  }, [source, setContent]);

  useEffect(() => {
    setLogsFollow(false);
    setLogsQuery("");
    setLogsLoading(false);
    setLogsDownloadLoading(false);
    setLogsContainer("");
    setLogsPodFilter("");
    setDeploymentLogPods([]);
    setDeploymentLogContainers([]);
  }, [currentObjectKey]);

  useEffect(
    () => () => {
      downloadRef.current?.abort();
      downloadRef.current = null;
    },
    [currentObjectKey],
  );

  // Following a pod is a stream (see below); the one-shot load is what fills
  // the tab before that, and what serves deployments, which read many pods.
  const streaming = Boolean(pod) && tab === "logs" && logsFollow && !isDeploymentResource;

  useEffect(() => {
    if (!pod || tab !== "logs" || streaming) return;
    const controller = new AbortController();

    setLogsLoading(true);
    setError(null);

    if (isDeploymentResource) {
      api
        .deploymentLogTargets(clusterId, String(pod.namespace), pod.name, controller.signal)
        .then((targets) => {
          if (controller.signal.aborted) return "";
          const podNames = targets.pods.map((item) => item.name).filter(Boolean);
          setDeploymentLogPods(podNames);
          setDeploymentLogContainers(targets.containers || []);
          const selectedPod = logsPodFilter && podNames.includes(logsPodFilter) ? logsPodFilter : "";
          if (logsPodFilter && !podNames.includes(logsPodFilter)) setLogsPodFilter("");
          return api.deploymentLogs(
            clusterId,
            String(pod.namespace),
            pod.name,
            {
              tail: logsTail,
              previous: logsPrevious,
              timestamps: logsTimestamps,
              container: logsContainer || undefined,
              pod: selectedPod || undefined,
            },
            controller.signal,
          );
        })
        .then((text) => {
          if (controller.signal.aborted || typeof text !== "string") return;
          setContent((current) => (current.snapshot === text ? current : logSnapshot(text)));
        })
        .catch((err) => {
          if (controller.signal.aborted || isAbortError(err)) return;
          setContent(emptyLogs);
          setError(toErrorInfo(err));
        })
        .finally(() => {
          if (!controller.signal.aborted) setLogsLoading(false);
        });
      return () => controller.abort();
    }

    const selectedContainer = logsContainer || defaultContainer;
    api
      .podLogs(
        clusterId,
        String(pod.namespace),
        pod.name,
        {
          tail: logsTail,
          previous: logsPrevious,
          timestamps: logsTimestamps,
          container: selectedContainer || undefined,
        },
        controller.signal,
      )
      .then((text) => {
        if (controller.signal.aborted) return;
        setContent((current) => (current.snapshot === text ? current : logSnapshot(text)));
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setContent(emptyLogs);
        setError(toErrorInfo(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLogsLoading(false);
      });
    return () => controller.abort();
  }, [
    api,
    clusterId,
    podUid,
    podName,
    podNamespace,
    resource,
    isDeploymentResource,
    tab,
    streaming,
    logsTail,
    logsPrevious,
    logsTimestamps,
    logsContainer,
    defaultContainer,
    logsPodFilter,
    logsRefreshToken,
  ]);

  // Following used to re-run `kubectl logs --tail=500` every three seconds and
  // transfer the whole tail again, whatever had changed. One socket carries one
  // `kubectl logs -f`, and lines arrive as the pod writes them.
  useEffect(() => {
    if (!streaming || !podName) return;
    const container = streamContainer;
    let socket: WebSocket | null = null;
    let closed = false;
    let reconnect: number | null = null;
    // Lines are appended in batches rather than one setState per line.
    let buffered: string[] = [];
    let flush: number | null = null;
    // A new stream starts from its own tail, so its first batch replaces what
    // the tab shows rather than being appended to it. Replacing on the first
    // batch - not on open - keeps the old lines readable until the new ones are
    // there; clearing on open is what made a reconnect flash "No log lines".
    let replaceOnNextBatch = false;
    // kubectl exiting 0 means the stream reached its end - the container
    // stopped, the pod went away - and there is nothing to reconnect to.
    // Any other exit is a failure to retry, further apart each time it repeats.
    let finished = false;
    let failures = 0;

    const commit = () => {
      flush = null;
      if (closed || buffered.length === 0) return;
      const appended = buffered;
      buffered = [];
      if (replaceOnNextBatch) {
        replaceOnNextBatch = false;
        setContent(appendLogs(emptyLogs, appended));
        return;
      }
      setContent((current) => appendLogs(current, appended));
    };

    const connect = () => {
      if (closed) return;
      setLogsLoading(true);
      const next = new WebSocket(api.podLogsStreamUrl(clusterId, podNamespace, podName, { container, tail: logsTail, timestamps: logsTimestamps, previous: logsPrevious }));
      socket = next;

      next.onopen = () => {
        if (socket !== next || closed) return;
        setLogsLoading(false);
        setError(null);
        buffered = [];
        replaceOnNextBatch = true;
      };
      next.onmessage = (event) => {
        if (socket !== next || closed) return;
        const message = api.parsePodLogsStreamMessage(String(event.data ?? ""));
        if (!message) return;
        if (message.type === "lines" && Array.isArray(message.lines)) {
          failures = 0;
          if (message.dropped) buffered.push(`… ${message.dropped} lines dropped, the stream was ahead of the window …`);
          buffered.push(...message.lines);
          if (flush === null) flush = window.setTimeout(commit, 60);
          return;
        }
        if (message.type === "error" && message.message) {
          setError(toErrorInfo(new Error(message.message)));
          return;
        }
        if (message.type === "ended") {
          if (message.exitCode === 0) finished = true;
          else failures += 1;
          commit();
          setLogsLoading(false);
        }
      };
      next.onerror = () => {
        if (socket !== next || closed) return;
        setLogsLoading(false);
      };
      next.onclose = () => {
        if (socket !== next || closed) return;
        socket = null;
        setLogsLoading(false);
        // A dropped stream is retried while follow is still on - after 1s, then
        // 2, 5, 10 and 30s while it keeps failing; turning follow off, or leaving
        // the tab, stops it for good. A finished one is not retried: kubectl
        // would end again at once. Refresh, or toggling follow, starts it again.
        if (finished) return;
        reconnect = window.setTimeout(connect, LOG_STREAM_RETRY_DELAYS_MS[Math.min(failures, LOG_STREAM_RETRY_DELAYS_MS.length - 1)]);
      };
    };

    connect();
    return () => {
      closed = true;
      if (flush !== null) window.clearTimeout(flush);
      if (reconnect !== null) window.clearTimeout(reconnect);
      if (socket && socket.readyState <= WebSocket.OPEN) socket.close();
      setLogsLoading(false);
    };
  }, [api, clusterId, podUid, podName, podNamespace, streaming, streamContainer, logsTail, logsTimestamps, logsPrevious, logsRefreshToken, setContent, setError]);

  async function downloadFullLogs(save = downloadTextFile) {
    if (!pod || downloadRef.current) return;
    const controller = new AbortController();
    downloadRef.current = controller;
    setLogsDownloadLoading(true);
    setError(null);
    try {
      const options = {
        all: true,
        previous: logsPrevious,
        timestamps: logsTimestamps,
        container: (isDeploymentResource ? logsContainer : streamContainer) || undefined,
      };
      const namespace = String(pod.namespace);
      const text = isDeploymentResource
        ? await api.deploymentLogs(clusterId, namespace, pod.name, { ...options, pod: logsPodFilter || undefined }, controller.signal)
        : await api.podLogs(clusterId, namespace, pod.name, options, controller.signal);
      if (!controller.signal.aborted) save(`${pod.name}${isDeploymentResource ? ".deployment" : ""}.full.log`, text);
    } catch (err) {
      if (!controller.signal.aborted && !isAbortError(err)) setError(toErrorInfo(err));
    } finally {
      if (downloadRef.current === controller) {
        downloadRef.current = null;
        setLogsDownloadLoading(false);
      }
    }
  }

  return {
    logsLoading,
    logsDownloadLoading,
    logsTail,
    setLogsTail,
    logsPrevious,
    setLogsPrevious,
    logsTimestamps,
    setLogsTimestamps,
    logsFollow,
    setLogsFollow,
    logsQuery,
    setLogsQuery,
    logsFilterMatches,
    setLogsFilterMatches,
    logsContainer,
    setLogsContainer,
    podLogsContainer: logsContainer || defaultContainer,
    logsPodFilter,
    setLogsPodFilter,
    deploymentLogPods,
    deploymentLogContainers,
    downloadFullLogs,
    refreshLogs: () => setLogsRefreshToken((current) => current + 1),
  };
}
