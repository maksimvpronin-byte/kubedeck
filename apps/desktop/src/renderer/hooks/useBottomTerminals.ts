import { useMemo, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { MAX_TERMINAL_SESSIONS } from "../../shared/detachedWindow";
import type { BottomTerminalTarget } from "../components/BottomTerminalPanel";
import type { Cluster, ErrorInfo, ResourceRow } from "../types";

interface Options {
  activeCluster: Cluster | null;
  clusters?: Cluster[];
  t: (key: string) => string;
  setError: Dispatch<SetStateAction<ErrorInfo | null>>;
}

export function useBottomTerminals({ activeCluster, clusters, t, setError }: Options) {
  const limitReached = () => setError({ code: "LIMIT_REACHED", message: t("terminals.limitReached").replace("{max}", String(MAX_TERMINAL_SESSIONS)), rawStderr: "", commandPreview: "" });
  const [bottomTerminals, setBottomTerminals] = useState<BottomTerminalTarget[]>([]);
  const terminalTargets = useMemo(
    () =>
      bottomTerminals.map((target) => {
        const name = clusters?.find((cluster) => cluster.id === target.clusterId)?.displayName ?? (activeCluster?.id === target.clusterId ? activeCluster.displayName : undefined);
        return name && name !== target.clusterName ? { ...target, clusterName: name } : target;
      }),
    [bottomTerminals, clusters, activeCluster],
  );
  const [activeBottomTerminalId, setActiveBottomTerminalId] = useState<string | null>(null);
  const [bottomTerminalOpenToken, setBottomTerminalOpenToken] = useState(0);
  const nextPodTerminal = useRef(0);

  function openBottomTerminal(pod: ResourceRow, containers: string[], container: string) {
    if (!activeCluster) return;
    const existing = bottomTerminals.find(
      (target) =>
        target.kind === "pod" &&
        target.clusterId === activeCluster.id &&
        (target.pod.namespace || "default") === (pod.namespace || "default") &&
        (target.pod.uid || target.pod.name) === (pod.uid || pod.name) &&
        target.container === container,
    );
    if (existing) {
      setActiveBottomTerminalId(existing.id);
      setBottomTerminalOpenToken((current) => current + 1);
      return;
    }
    if (bottomTerminals.length >= MAX_TERMINAL_SESSIONS) {
      limitReached();
      return;
    }
    const id = `pod-${++nextPodTerminal.current}`;
    setBottomTerminals((current) => [...current, { kind: "pod", id, clusterId: activeCluster.id, clusterName: activeCluster.displayName, pod, containers, container }]);
    setActiveBottomTerminalId(id);
    setBottomTerminalOpenToken((current) => current + 1);
  }

  function openBottomNodeSsh(node: ResourceRow) {
    if (!activeCluster) return;
    const id = `ssh\u0000${activeCluster.id}\u0000${String(node.uid || node.name)}`;
    const existing = bottomTerminals.find((target) => target.id === id);
    if (existing) {
      setActiveBottomTerminalId(existing.id);
      setBottomTerminalOpenToken((current) => current + 1);
      return;
    }
    if (bottomTerminals.length >= MAX_TERMINAL_SESSIONS) {
      limitReached();
      return;
    }
    setBottomTerminals((current) => [...current, { kind: "node-ssh", id, clusterId: activeCluster.id, clusterName: activeCluster.displayName, node }]);
    setActiveBottomTerminalId(id);
    setBottomTerminalOpenToken((current) => current + 1);
  }

  function closeBottomTerminal(id: string) {
    const index = bottomTerminals.findIndex((target) => target.id === id);
    const next = bottomTerminals.filter((target) => target.id !== id);
    setBottomTerminals(next);
    if (id === activeBottomTerminalId) setActiveBottomTerminalId(next[Math.min(index, next.length - 1)]?.id ?? null);
  }

  function setBottomTerminalContainer(id: string, container: string) {
    setBottomTerminals((current) => current.map((target) => (target.id === id && target.kind === "pod" ? { ...target, container } : target)));
  }

  const latest = useRef(bottomTerminals);
  latest.current = bottomTerminals;
  function removeClusterTerminals(clusterId: string) {
    const remaining = latest.current.filter((target) => target.clusterId !== clusterId);
    setBottomTerminals((current) => current.filter((t) => t.clusterId !== clusterId));
    setActiveBottomTerminalId((current) => (remaining.some((target) => target.id === current) ? current : (remaining[0]?.id ?? null)));
  }

  return {
    bottomTerminals: terminalTargets,
    activeBottomTerminalId,
    setActiveBottomTerminalId,
    bottomTerminalOpenToken,
    openBottomTerminal,
    openBottomNodeSsh,
    closeBottomTerminal,
    setBottomTerminalContainer,
    removeClusterTerminals,
  };
}
