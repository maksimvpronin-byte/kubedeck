import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { ApiClient } from "../api";
import { beginBootStage, completeBootStage, failBootStage, finishBootWhenIdle } from "../bootProgress";
import type { AppConfig, Cluster, ClusterLiveSessions, ErrorInfo, ResourceDefinition, ResourceRow } from "../types";
import { asErrorInfo } from "../utils/errors";
import { normalizeSettingsSsh } from "../utils/sshDefaults";
import { useNamespaceRefresh } from "./useNamespaceRefresh";

interface Options {
  drawerDirtyRef?: { current: boolean };
  initialSelectedNamespaces: string[];
  initialSelectedNamespacesByClusterId?: unknown;
  setRows: Dispatch<SetStateAction<Record<string, ResourceRow[]>>>;
  setSelectedRow: Dispatch<SetStateAction<ResourceRow | null>>;
  setLoading: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<ErrorInfo | null>>;
}

// Long enough for the resource load that follows an open cluster to begin -
// it was 96ms when this was measured - and short enough not to sit on a window
// that has nothing else to wait for.
const BOOT_HANDOVER_GRACE_MS = 600;

function normalizeConfig(config: AppConfig): AppConfig {
  return { ...config, settings: normalizeSettingsSsh(config.settings) };
}

export function isActiveClusterConfigured(config: AppConfig | null, activeCluster: Cluster | null) {
  return !config || !activeCluster || config.clusters.some((cluster) => cluster.id === activeCluster.id);
}

export function useClusterController({ drawerDirtyRef, initialSelectedNamespaces, initialSelectedNamespacesByClusterId, setRows, setSelectedRow, setLoading, setError }: Options) {
  const [api, setApi] = useState<ApiClient | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [backendOk, setBackendOk] = useState(false);
  const [kubectlVersion, setKubectlVersion] = useState("");
  const [activeCluster, setActiveCluster] = useState<Cluster | null>(null);
  const [unavailableCluster, setUnavailableCluster] = useState<Cluster | null>(null);
  const [openingClusterId, setOpeningClusterId] = useState<string | null>(null);
  const [resourceDefinitions, setResourceDefinitions] = useState<ResourceDefinition[]>([]);
  const [runtimeError, setRuntimeError] = useState("");
  const [renameLabelDraft, setRenameLabelDraft] = useState("");
  const [renameTarget, setRenameTarget] = useState<Cluster | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [reorderingClusters, setReorderingClusters] = useState(false);
  const [disconnectTarget, setDisconnectTarget] = useState<{ cluster: Cluster; sessions: ClusterLiveSessions } | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const clusterOpenSequenceRef = useRef(0);
  const currentClusterId = useRef(activeCluster?.id);
  currentClusterId.current = activeCluster?.id;
  const configSequence = useRef(0);
  // Same rule as the resource loader: whoever turned the loading flag on turns
  // it off, even when a silent reopen superseded it.
  const clusterOpenLoadingOwnerRef = useRef<number | null>(null);

  const settings = config?.settings;
  const namespaceController = useNamespaceRefresh({
    api,
    activeClusterId: activeCluster?.id,
    settings,
    initialSelectedNamespaces,
    initialSelectedNamespacesByClusterId,
    onError: setError,
  });

  const discovery = useRef<{ id: string; controller: AbortController } | null>(null);
  const cancelDiscovery = useCallback((id?: string) => {
    if (!discovery.current || (id && discovery.current.id !== id)) return;
    discovery.current.controller.abort();
    discovery.current = null;
    setResourceDefinitions([]);
  }, []);
  const discover = useCallback(
    (client: Pick<ApiClient, "resourceDefinitions">, id: string, visit: number) => {
      cancelDiscovery();
      const controller = new AbortController();
      discovery.current = { id, controller };
      const current = () => !controller.signal.aborted && clusterOpenSequenceRef.current === visit;
      client.resourceDefinitions(id, controller.signal).then(
        (result) => {
          if (current()) setResourceDefinitions(result.items);
        },
        (error) => {
          if (current()) setError(asErrorInfo(error));
        },
      );
    },
    [cancelDiscovery, setError],
  );

  // A successful open changes the gateway registry even if another cluster
  // has become the active selection. Refresh the rail independently.
  const syncOpen = useCallback(
    async (client: Pick<ApiClient, "config">, cluster: Cluster, visit: number) => {
      if (visit === clusterOpenSequenceRef.current)
        setConfig((current) => (current ? { ...current, connectedClusterIds: [...new Set([...(current.connectedClusterIds ?? []), cluster.id])] } : current));
      const id = ++configSequence.current;
      try {
        const next = await client.config();
        if (id === configSequence.current) setConfig(normalizeConfig(next));
      } catch (error) {
        if (id === configSequence.current && visit === clusterOpenSequenceRef.current) setError(asErrorInfo(error));
      }
    },
    [setError],
  );

  const reloadConfig = useCallback(async () => {
    if (!api) return;
    const id = ++configSequence.current;
    const next = await api.config();
    if (id === configSequence.current) setConfig(normalizeConfig(next));
  }, [api]);

  useEffect(() => {
    if (!window.kubedeck) {
      setRuntimeError("KubeDeck requires the Electron desktop runtime.");
      failBootStage("gateway", "no Electron runtime");
      return;
    }
    let cancelled = false;
    // The boot screen is on top of the window until this whole chain settles,
    // so every branch through it has to report what it is waiting for.
    beginBootStage("gateway");
    void window.kubedeck
      .getBackendAuth()
      .then(({ baseUrl, token }) => {
        if (cancelled) return;
        const client = new ApiClient(baseUrl, token);
        setApi(client);
        void client
          .health()
          .then(() => {
            setBackendOk(true);
            completeBootStage("gateway");
          })
          .catch((error) => {
            const info = asErrorInfo(error);
            failBootStage("gateway", info.message);
            setError(info);
          });
        beginBootStage("config");
        const initialConfigId = ++configSequence.current;
        void client
          .config()
          .then((next) => {
            if (initialConfigId === configSequence.current) setConfig(normalizeConfig(next));
            completeBootStage("config");
          })
          .catch((error) => {
            const info = asErrorInfo(error);
            failBootStage("config", info.message);
            setError(info);
          });
        beginBootStage("kubectl");
        void client
          .kubectlStatus()
          .then((status) => {
            setKubectlVersion(status.version.gitVersion ?? "ok");
            completeBootStage("kubectl");
          })
          .catch((error) => {
            const info = asErrorInfo(error);
            failBootStage("kubectl", info.message);
            setError(info);
          });
        const requestId = clusterOpenSequenceRef.current + 1;
        clusterOpenSequenceRef.current = requestId;
        beginBootStage("cluster");
        void client
          .openLastCluster()
          .then(async (result) => {
            if (cancelled || !result.cluster) return;
            if (clusterOpenSequenceRef.current !== requestId) return syncOpen(client, result.cluster, requestId);
            beginBootStage("cluster", result.cluster.displayName);
            // Built-in lists do not need the definitions, so the table starts
            // loading now and they fill in when discovery answers.
            discover(client, result.cluster.id, requestId);
            namespaceController.activateClusterNamespaces(
              result.cluster.id,
              (result.namespaces ?? []).map((item) => item.metadata.name),
            );
            setActiveCluster(result.cluster);
            setUnavailableCluster(null);
            setResourceDefinitions([]);
            await syncOpen(client, result.cluster, requestId);
          })
          .catch((error) => {
            if (cancelled || clusterOpenSequenceRef.current !== requestId) return;
            const info = asErrorInfo(error);
            failBootStage("cluster", info.message);
            setError(info);
          })
          // The cluster is open, but the window is not usable until its first
          // table has rows - and that load starts a moment later, from an effect
          // this hook cannot see. So the screen is asked to end once nothing is
          // in flight: a resource load that begins inside the grace period holds
          // it open until the rows land, and a section that loads no table at
          // all lets it go immediately.
          .finally(() => {
            completeBootStage("cluster");
            finishBootWhenIdle(BOOT_HANDOVER_GRACE_MS);
          });
      })
      .catch((error) => {
        const info = asErrorInfo(error);
        failBootStage("gateway", info.message);
        setError(info);
      });
    return () => {
      cancelled = true;
      discovery.current?.controller.abort();
      clusterOpenSequenceRef.current++;
      configSequence.current++;
    };
  }, [setError, namespaceController.activateClusterNamespaces, discover, syncOpen]);

  useEffect(() => {
    if (!config || !activeCluster) return;
    if (isActiveClusterConfigured(config, activeCluster)) return;
    setActiveCluster(null);
    setUnavailableCluster(null);
    namespaceController.setNamespaces([]);
    namespaceController.forgetClusterNamespaces(activeCluster.id);
    setRows({});
    setSelectedRow(null);
  }, [config, activeCluster, namespaceController.setNamespaces, namespaceController.forgetClusterNamespaces, setRows, setSelectedRow]);

  const importKubeconfig = useCallback(async () => {
    if (!api) return;
    const source = await window.kubedeck.selectKubeconfig();
    if (!source) return;
    try {
      await api.importCluster(source);
      setError(null);
      await reloadConfig().catch(() => setError(asErrorInfo(new Error("Imported. Refresh the cluster list before importing again."))));
    } catch (error) {
      setError(asErrorInfo(error));
      throw error;
    }
  }, [api, reloadConfig, setError]);

  const openCluster = useCallback(
    async (cluster: Cluster, silent = false) => {
      if (!api) return;
      const initiallyDirty = drawerDirtyRef?.current;
      const newlyDirty = () => !initiallyDirty && drawerDirtyRef?.current;
      const requestId = clusterOpenSequenceRef.current + 1;
      clusterOpenSequenceRef.current = requestId;
      if (!silent || clusterOpenLoadingOwnerRef.current !== null) {
        clusterOpenLoadingOwnerRef.current = requestId;
        setLoading(true);
      }
      if (!silent) setOpeningClusterId(cluster.id);
      try {
        await api.clearResourceCache(cluster.id).catch(() => undefined);
        if (clusterOpenSequenceRef.current !== requestId) return;
        const result = await api.openCluster(cluster.id);
        if (clusterOpenSequenceRef.current !== requestId) return syncOpen(api, result.cluster, requestId);
        if (newlyDirty()) return syncOpen(api, result.cluster, requestId);
        // Discovery requires a confirmed connection, but the first list
        // can still begin while discovery is in flight.
        discover(api, cluster.id, requestId);
        namespaceController.activateClusterNamespaces(
          result.cluster.id,
          result.namespaces.map((item) => item.metadata.name),
        );
        setActiveCluster(result.cluster);
        setUnavailableCluster(null);
        // The previous cluster's definitions would describe the wrong API.
        setResourceDefinitions([]);
        setError(null);
        await syncOpen(api, result.cluster, requestId);
      } catch (error) {
        if (clusterOpenSequenceRef.current !== requestId) return;
        if (newlyDirty()) {
          setError(asErrorInfo(error));
          throw error;
        }
        if (!silent && clusterOpenSequenceRef.current === requestId) {
          setActiveCluster(null);
          setUnavailableCluster(cluster);
          namespaceController.setNamespaces([]);
          setRows({});
          setError(asErrorInfo(error));
        }
        throw error;
      } finally {
        if (clusterOpenLoadingOwnerRef.current === requestId) {
          clusterOpenLoadingOwnerRef.current = null;
          setLoading(false);
        }
        if (!silent && clusterOpenSequenceRef.current === requestId) setOpeningClusterId((current) => (current === cluster.id ? null : current));
      }
    },
    [api, discover, syncOpen, namespaceController.activateClusterNamespaces, namespaceController.setNamespaces, setError, setLoading, setRows],
  );

  useEffect(() => {
    if (!api || !unavailableCluster || openingClusterId) return;
    let cancelled = false;
    let running = false;
    const retry = async () => {
      if (running) return;
      running = true;
      try {
        await openCluster(unavailableCluster, true);
      } catch {
        // The retry screen stays visible until the cluster becomes available.
      } finally {
        running = false;
      }
    };
    const timer = window.setInterval(() => {
      if (!cancelled) void retry();
    }, 10_000);
    void retry();
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [api, unavailableCluster, openingClusterId, openCluster]);

  const startRenameCluster = useCallback((cluster: Cluster) => {
    setRenameTarget(cluster);
    setRenameDraft(cluster.displayName);
    setRenameLabelDraft(cluster.railLabel ?? "");
  }, []);

  const cancelRenameCluster = useCallback(() => {
    if (renaming) return;
    setRenameTarget(null);
    setRenameDraft("");
  }, [renaming]);

  const saveClusterIdentity = useCallback(
    async (cluster: Cluster, name: string, label: string) => {
      if (!api || !name.trim()) return false;
      try {
        const renamed = await api.renameCluster(cluster.id, name, label);
        setActiveCluster((current) => (current?.id === renamed.id ? renamed : current));
        setUnavailableCluster((current) => (current?.id === renamed.id ? renamed : current));
        setConfig((current) => (current ? { ...current, clusters: current.clusters.map((x) => (x.id === renamed.id ? renamed : x)) } : current));
        setError(null);
        await reloadConfig().catch(() => setError(asErrorInfo(new Error("Rename saved. Could not refresh cluster list."))));
        return true;
      } catch (error) {
        setError(asErrorInfo(error));
        return false;
      }
    },
    [api, reloadConfig, setError],
  );

  const confirmRenameCluster = useCallback(async () => {
    // Enter in the name field reaches here as well as the button, which is
    // disabled while a rename is out; the key is not.
    if (!api || !renameTarget || renaming) return;
    const name = renameDraft.trim();
    if (!name) return;
    setRenaming(true);
    try {
      if (await saveClusterIdentity(renameTarget, name, renameLabelDraft)) {
        setRenameTarget(null);
        setRenameDraft("");
      }
    } finally {
      setRenaming(false);
    }
  }, [api, renameTarget, renameDraft, renameLabelDraft, renaming, saveClusterIdentity]);

  const removeCluster = useCallback(
    // The caller asks first: it also knows which tabs and terminals go with it.
    async (cluster: Cluster) => {
      if (!api) return false;
      await api.removeCluster(cluster.id);
      cancelDiscovery(cluster.id);
      setActiveCluster((current) => (current?.id === cluster.id ? null : current));
      setUnavailableCluster((current) => (current?.id === cluster.id ? null : current));
      namespaceController.forgetClusterNamespaces(cluster.id);
      setConfig((current) =>
        current ? { ...current, clusters: current.clusters.filter((x) => x.id !== cluster.id), connectedClusterIds: current.connectedClusterIds?.filter((id) => id !== cluster.id) } : current,
      );
      await reloadConfig().catch(() => setError(asErrorInfo(new Error("Cluster removed. Could not refresh cluster list."))));
      return true;
    },
    [api, cancelDiscovery, namespaceController.forgetClusterNamespaces, reloadConfig, setError],
  );

  const reorderClusters = useCallback(
    async (orderedClusters: Cluster[]) => {
      if (!api || !config || reorderingClusters) return;
      const previousClusters = config.clusters;
      function order(current: Cluster[], desired: Cluster[]) {
        const ranks = new Map(desired.map((item, index) => [item.id, index]));
        return [...current].sort((a, b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity));
      }
      setReorderingClusters(true);
      setConfig((current) => (current ? { ...current, clusters: order(current.clusters, orderedClusters) } : current));
      try {
        const result = await api.reorderClusters(orderedClusters.map((cluster) => cluster.id));
        setConfig((current) => (current ? { ...current, clusters: order(current.clusters, result.clusters) } : current));
        setError(null);
      } catch (error) {
        setConfig((current) => (current ? { ...current, clusters: order(current.clusters, previousClusters) } : current));
        setError(asErrorInfo(error));
      } finally {
        setReorderingClusters(false);
      }
    },
    [api, config, reorderingClusters, setError],
  );

  // Disconnecting stops the background work this cluster leaves behind - a
  // usage sampler on a timer and one kubectl watch process per resource kind
  // being viewed - which is what makes a rail of many clusters expensive. The
  // first attempt is never forced: if sessions someone may be using are open,
  // the backend refuses and names them, and the confirmation retries.
  const disconnectCluster = useCallback(
    async (cluster: Cluster, force = false) => {
      if (!api) return;
      const visit = clusterOpenSequenceRef.current;
      setDisconnecting(true);
      try {
        const result = await api.disconnectCluster(cluster.id, force);
        if (!result.ok) {
          setDisconnectTarget({ cluster, sessions: result.sessions });
          return;
        }
        setDisconnectTarget(null);
        if (visit === clusterOpenSequenceRef.current) {
          cancelDiscovery(cluster.id);
          setConfig((current) => (current ? { ...current, connectedClusterIds: current.connectedClusterIds?.filter((id) => id !== cluster.id) } : current));
        }
        if (cluster.id === currentClusterId.current && visit === clusterOpenSequenceRef.current) {
          setRows({});
          setSelectedRow(null);
        }
        await reloadConfig();
      } catch (error) {
        setError(asErrorInfo(error));
      } finally {
        setDisconnecting(false);
      }
    },
    [api, cancelDiscovery, reloadConfig, setError, setRows, setSelectedRow],
  );

  const cancelDisconnectCluster = useCallback(() => setDisconnectTarget(null), []);

  // Saving a kubeconfig disconnects the cluster on the backend. One that is on
  // screen - open, or behind the "cluster unavailable" panel - is opened again
  // in the open: the retry behind that panel is silent, so its error stayed the
  // one from before the save and read as if the edit had not been kept.
  const kubeconfigSaved = useCallback(
    async (cluster: Cluster, cleanupFailed = false) => {
      if (cleanupFailed) {
        configSequence.current++;
        if (cluster.id === currentClusterId.current || cluster.id === unavailableCluster?.id) {
          clusterOpenSequenceRef.current++;
          cancelDiscovery(cluster.id);
          setRows({});
          setSelectedRow(null);
          setActiveCluster(null);
          setUnavailableCluster(null);
          setOpeningClusterId(null);
        }
        setConfig((current) =>
          current
            ? { ...current, connectedClusterIds: current.connectedClusterIds?.filter((id) => id !== cluster.id), clusters: current.clusters.map((item) => (item.id === cluster.id ? cluster : item)) }
            : current,
        );
        setError({ code: "KUBECONFIG_CLEANUP_FAILED", message: "Kubeconfig saved. Some sessions failed to close. Restart KubeDeck before reconnecting.", rawStderr: "", commandPreview: "" });
        return;
      }
      if (cluster.id === activeCluster?.id || cluster.id === unavailableCluster?.id) {
        setRows({});
        setSelectedRow(null);
        await openCluster(cluster).catch(() => undefined);
        return;
      }
      await reloadConfig().catch(() => undefined);
    },
    [activeCluster?.id, unavailableCluster?.id, openCluster, reloadConfig, cancelDiscovery, setRows, setSelectedRow, setError],
  );

  return {
    api,
    config,
    setConfig,
    settings,
    backendOk,
    kubectlVersion,
    activeCluster,
    setActiveCluster,
    unavailableCluster,
    setUnavailableCluster,
    openingClusterId,
    resourceDefinitions,
    setResourceDefinitions,
    runtimeError,
    renameTarget,
    renameDraft,
    setRenameDraft,
    renameLabelDraft,
    setRenameLabelDraft,
    renaming,
    reorderingClusters,
    reloadConfig,
    importKubeconfig,
    openCluster,
    startRenameCluster,
    cancelRenameCluster,
    confirmRenameCluster,
    saveClusterIdentity,
    removeCluster,
    reorderClusters,
    connectedClusterIds: config?.connectedClusterIds ?? [],
    disconnectCluster,
    disconnectTarget,
    disconnecting,
    cancelDisconnectCluster,
    kubeconfigSaved,
    ...namespaceController,
  };
}
