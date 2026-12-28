import type { Dispatch, SetStateAction } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PodLogsApi } from "../api/contracts";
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
  api: PodLogsApi;
  connected?: boolean;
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

export function usePodDrawerLogs({ api, connected = true, clusterId, pod, resource, tab, currentObjectKey, isDeploymentResource, setContent, setError, preferences }: Options) {
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsDownloadLoading, setLogsDownloadLoading] = useState(false);
  const [downloadError, setDownloadError] = useState<ErrorInfo | null>(null);
  const [logsTail, setLogsTail] = useState(preferences?.tail ?? 500);
  const [logsPrevious, setLogsPrevious] = useState(preferences?.previous ?? false);
  const [logsTimestamps, setLogsTimestamps] = useState(preferences?.timestamps ?? false);
  const [logsFollow, setLogsFollow] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [streamEnded, setStreamEnded] = useState(false);
  const finishedSource = useRef<string | null>(null);
  const [logsQuery, setLogsQuery] = useState("");
  const [logsFilterMatches, setLogsFilterMatches] = useState(false);
  const [logsRefreshToken, setLogsRefreshToken] = useState(0);
  const [logsContainer, setLogsContainer] = useState("");
  const [logsPodFilter, setLogsPodFilter] = useState("");
  const [deploymentLogPods, setDeploymentLogPods] = useState<string[]>([]);
  const [deploymentLogContainers, setDeploymentLogContainers] = useState<string[]>([]);
  const downloadRef = useRef<AbortController | null>(null);

  // Keep a detached viewer readable on disconnect. Turning Follow off must
  // not turn the closed stream into a fresh snapshot request.
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (!connected) {
      setLogsFollow(false);
      downloadRef.current?.abort();
      setLogsLoading(false);
      setPaused(true);
    }
  }, [connected]);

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
  const activeTimestamps = useRef(logsTimestamps);
  const connectedRef = useRef(connected);
  useLayoutEffect(() => {
    connectedRef.current = connected;
    // A quiet stream may never send a batch to replace the old format.
    const formatChanged = connected && !paused && activeTimestamps.current !== logsTimestamps;
    if (source === activeSource.current && !formatChanged) return;
    // A late export would use the same filename as the newly selected logs.
    downloadRef.current?.abort();
    downloadRef.current = null;
    setLogsDownloadLoading(false);
    setDownloadError(null);
    activeSource.current = source;
    activeTimestamps.current = logsTimestamps;
    setContent(emptyLogs);
  }, [source, connected, paused, logsTimestamps, setContent]);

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
  const pollingDeployment = isDeploymentResource && logsFollow;
  const streaming = Boolean(pod) && tab === "logs" && logsFollow && !isDeploymentResource;

  useEffect(() => {
    const endedSource = finishedSource.current;
    finishedSource.current = null;
    if (endedSource === activeSource.current) return;
    if (!connected || paused || !pod || tab !== "logs" || streaming) return;
    setStreamEnded(false);
    const controller = new AbortController();

    setLogsLoading(true);
    setError(null);

    if (isDeploymentResource) {
      let timer: number | undefined;
      const { signal } = controller;
      async function readDeployment() {
        try {
          const targets = await api.deploymentLogTargets(clusterId, podNamespace, podName, signal, podUid);
          if (signal.aborted) return;
          const names = targets.pods.map((item) => item.name).filter(Boolean);
          setDeploymentLogPods(names);
          setDeploymentLogContainers(targets.containers || []);
          if (logsContainer && !targets.containers?.includes(logsContainer)) {
            setLogsContainer("");
            return;
          }
          if (logsPodFilter && !names.includes(logsPodFilter)) {
            setLogsPodFilter("");
            return;
          }
          const text = await api.deploymentLogs(
            clusterId,
            podNamespace,
            podName,
            {
              uid: podUid,
              tail: logsTail,
              previous: logsPrevious,
              timestamps: logsTimestamps,
              container: logsContainer || undefined,
              pod: logsPodFilter || undefined,
            },
            signal,
          );
          if (signal.aborted) return;
          setError(null);
          setContent((current) => (current.snapshot === text ? current : logSnapshot(text)));
        } catch (err) {
          if (signal.aborted || isAbortError(err)) return;
          setContent(emptyLogs);
          setError(toErrorInfo(err));
        } finally {
          if (!signal.aborted) {
            setLogsLoading(false);
            if (pollingDeployment) timer = window.setTimeout(() => void readDeployment(), 3000);
          }
        }
      }
      void readDeployment();
      return () => {
        controller.abort();
        window.clearTimeout(timer);
      };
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
          uid: podUid,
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
    connected,
    paused,
    clusterId,
    podUid,
    podName,
    podNamespace,
    resource,
    isDeploymentResource,
    tab,
    streaming,
    pollingDeployment,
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
    if (!connected || paused || !streaming || !podName) return;
    setStreamEnded(false);
    const streamSource = activeSource.current;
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
      const next = new WebSocket(api.podLogsStreamUrl(clusterId, podNamespace, podName, { uid: podUid, container, tail: logsTail, timestamps: logsTimestamps, previous: logsPrevious }));
      socket = next;

      next.onopen = () => {
        if (socket !== next || closed) return;
        setReconnecting(false);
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
          if (/forbidden|unauthorized|server has asked for the client to provide credentials|could not verify pod identity|pod log target not found/i.test(message.message)) {
            buffered = [];
            finished = true;
            setContent(emptyLogs);
            setPaused(true);
            setLogsFollow(false);
          }
          setError(toErrorInfo(new Error(message.message)));
          return;
        }
        if (message.type === "ended") {
          if (message.exitCode === 0) finished = true;
          else failures = Math.max(failures, 1);
          commit();
          // A clean EOF before the first batch confirms the new tail is empty.
          if (finished && replaceOnNextBatch) setContent(emptyLogs);
          if (finished) {
            // Preserve the final batch instead of replacing it with a one-shot read.
            finishedSource.current = streamSource;
            setStreamEnded(true);
            setLogsFollow(false);
          }
          setLogsLoading(false);
        }
      };
      next.onerror = () => {
        if (socket !== next || closed) return;
        setLogsLoading(false);
      };
      next.onclose = (event) => {
        if (socket !== next || closed) return;
        socket = null;
        setLogsLoading(false);
        if (event?.code === 1001 && (event.reason === "Cluster disconnected" || event.reason === "KubeDeck is shutting down")) {
          if (flush !== null) window.clearTimeout(flush);
          commit();
          setPaused(true);
          setLogsFollow(false);
          return;
        }
        // A dropped stream is retried while follow is still on - after 1s, then
        // 2, 5, 10 and 30s while it keeps failing; turning follow off, or leaving
        // the tab, stops it for good. A finished one is not retried: kubectl
        // would end again at once. Refresh, or toggling follow, starts it again.
        if (event?.code === 1008) {
          setPaused(true);
          setLogsFollow(false);
          return;
        }
        if (finished) return;
        setReconnecting(true);
        reconnect = window.setTimeout(connect, LOG_STREAM_RETRY_DELAYS_MS[failures]);
        failures = Math.min(failures + 1, LOG_STREAM_RETRY_DELAYS_MS.length - 1);
      };
    };

    connect();
    return () => {
      if (flush !== null) window.clearTimeout(flush);
      // The cluster status can reach the viewer before the socket close event.
      if (!connectedRef.current && streamSource === activeSource.current) commit();
      closed = true;
      if (reconnect !== null) window.clearTimeout(reconnect);
      setReconnecting(false);
      if (socket && socket.readyState <= WebSocket.OPEN) socket.close();
      setLogsLoading(false);
    };
  }, [api, connected, paused, clusterId, podUid, podName, podNamespace, streaming, streamContainer, logsTail, logsTimestamps, logsPrevious, logsRefreshToken, setContent, setError]);

  async function downloadFullLogs(save = downloadTextFile) {
    if (!connected || !pod || downloadRef.current) return;
    const controller = new AbortController();
    downloadRef.current = controller;
    setLogsDownloadLoading(true);
    setDownloadError(null);
    try {
      const options = {
        all: true,
        uid: podUid,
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
      if (!controller.signal.aborted && !isAbortError(err)) setDownloadError(toErrorInfo(err));
    } finally {
      if (downloadRef.current === controller) {
        downloadRef.current = null;
        setLogsDownloadLoading(false);
      }
    }
  }

  return {
    paused: paused || streamEnded,
    logsLoading,
    logsDownloadLoading,
    downloadError,
    logsTail,
    setLogsTail,
    logsPrevious,
    setLogsPrevious,
    logsTimestamps,
    setLogsTimestamps,
    logsFollow,
    reconnecting,
    setLogsFollow: (enabled: boolean) => {
      if (!connected) return;
      if (enabled) setPaused(false);
      setLogsFollow(enabled);
    },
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
    refreshLogs: () => {
      if (!connected) return;
      setPaused(false);
      setLogsRefreshToken((current) => current + 1);
    },
  };
}
