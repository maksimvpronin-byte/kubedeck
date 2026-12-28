import type { Dispatch, MutableRefObject, MouseEvent as ReactMouseEvent, SetStateAction } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ResourceListApi } from "../api/contracts";
import type { Cluster, ErrorInfo, NavigationGuard, ResourceRow, Section } from "../types";
import { asErrorInfo } from "../utils/errors";
import { matchesResourceUid } from "../utils/kubeResources";
import {
  closeResourceWorkspaceTab,
  type DrawerTabMemory,
  drawerTabForResource,
  type ResourceWorkspaceTab,
  rememberDrawerTab,
  resourceWorkspaceTabId,
  upsertResourceWorkspaceTab,
} from "../utils/workspaceTabs";
import type { SelectedResourceTarget } from "./useResourceNavigation";

interface Options {
  api: ResourceListApi | null;
  activeCluster: Cluster | null;
  clusters: Cluster[];
  section: Section;
  selectedPod: ResourceRow | null;
  selectedTarget: SelectedResourceTarget | null;
  currentSelectedTarget: SelectedResourceTarget | null;
  setSelectedTarget: Dispatch<SetStateAction<SelectedResourceTarget | null>>;
  setSection: Dispatch<SetStateAction<Section>>;
  setResourceTab: Dispatch<SetStateAction<string>>;
  setError: Dispatch<SetStateAction<ErrorInfo | null>>;
  confirmDrawerNavigation: NavigationGuard;
  keepCurrentSelection: () => void;
  cancelLookup?: () => void;
  disconnectCluster: (cluster: Cluster) => Promise<void> | void;
  openCluster: (cluster: Cluster) => Promise<void> | void;
  drawerDirtyRef: MutableRefObject<boolean>;
  drawerEditRevision?: MutableRefObject<number>;
  pinNextSelectionRef: MutableRefObject<boolean>;
}

export function useResourceWorkspaceTabs({
  api,
  activeCluster,
  clusters,
  section,
  selectedPod,
  selectedTarget,
  currentSelectedTarget,
  setSelectedTarget,
  setSection,
  setResourceTab,
  setError,
  confirmDrawerNavigation,
  keepCurrentSelection,
  cancelLookup,
  openCluster,
  disconnectCluster,
  drawerDirtyRef,
  drawerEditRevision,
  pinNextSelectionRef,
}: Options) {
  const [savedTabs, setResourceWorkspaceTabs] = useState<ResourceWorkspaceTab[]>([]);
  const resourceWorkspaceTabs = useMemo(
    () =>
      savedTabs.map((tab) => {
        const label = clusters.find((cluster) => cluster.id === tab.clusterId)?.displayName;
        return label && label !== tab.clusterName ? { ...tab, clusterName: label } : tab;
      }),
    [savedTabs, clusters],
  );
  const [activeResourceTabId, setActiveResourceTabId] = useState<string | null>(null);
  const [drawerTabMemory, setDrawerTabMemory] = useState<DrawerTabMemory>({});
  const resourceActivationRef = useRef(0);
  const pendingActivation = useRef<AbortController | null>(null);
  const cancelTabActivation = useCallback(() => {
    resourceActivationRef.current++;
    pendingActivation.current?.abort();
    pendingActivation.current = null;
  }, []);
  const leaveActiveTab = useCallback(() => {
    cancelTabActivation();
    setActiveResourceTabId(null);
  }, [cancelTabActivation]);
  useEffect(() => cancelTabActivation, [cancelTabActivation]);
  const latestTabs = useRef(resourceWorkspaceTabs);
  latestTabs.current = resourceWorkspaceTabs;

  const activeResourceWorkspaceTab = resourceWorkspaceTabs.find((tab) => tab.id === activeResourceTabId) ?? null;
  const displayedResourceWorkspaceTab: ResourceWorkspaceTab | null =
    activeResourceWorkspaceTab ??
    (activeCluster && currentSelectedTarget
      ? {
          id: resourceWorkspaceTabId(activeCluster.id, currentSelectedTarget.resource, currentSelectedTarget.row),
          clusterId: activeCluster.id,
          clusterName: activeCluster.displayName,
          section,
          resource: currentSelectedTarget.resource,
          namespace: String(currentSelectedTarget.row.namespace || "_cluster"),
          row: currentSelectedTarget.row,
          drawerTab: drawerTabForResource(drawerTabMemory, currentSelectedTarget.resource),
          status: "ready",
        }
      : null);

  useEffect(() => {
    if (!activeCluster || !selectedTarget || selectedTarget.clusterId !== activeCluster.id) return;
    if (!pinNextSelectionRef.current) return;
    cancelTabActivation();
    pinNextSelectionRef.current = false;
    const id = resourceWorkspaceTabId(activeCluster.id, selectedTarget.resource, selectedTarget.row);
    const candidate: ResourceWorkspaceTab = {
      id,
      clusterId: activeCluster.id,
      clusterName: activeCluster.displayName,
      section,
      resource: selectedTarget.resource,
      namespace: String(selectedTarget.row.namespace || "_cluster"),
      row: selectedTarget.row,
      drawerTab: drawerTabForResource(drawerTabMemory, selectedTarget.resource),
      status: "ready",
    };
    setResourceWorkspaceTabs((current) => {
      const result = upsertResourceWorkspaceTab(current, candidate);
      if (result.limited) {
        setError({ code: "LIMIT_REACHED", message: "Close a resource tab before opening another (10 maximum).", rawStderr: "", commandPreview: "" });
      } else setActiveResourceTabId(result.activeId);
      return result.tabs;
    });
  }, [activeCluster?.id, activeCluster?.displayName, selectedTarget, section]);

  const showResourceTab = useCallback(
    async (tab: ResourceWorkspaceTab, returningLogs?: AbortSignal) => {
      if (returningLogs?.aborted) return false;
      cancelTabActivation();
      cancelLookup?.();
      const cluster = clusters.find((item) => item.id === tab.clusterId);
      if (!cluster || !api) {
        if (!returningLogs) setResourceWorkspaceTabs((current) => current.map((item) => (item.id === tab.id ? { ...item, status: "unavailable" } : item)));
        return false;
      }
      const requestId = resourceActivationRef.current;
      const discardApproved = drawerDirtyRef.current;
      const editRevision = drawerEditRevision?.current;
      const controller = new AbortController();
      pendingActivation.current = controller;
      if (!returningLogs) {
        const previous = tab.status === "loading" ? "ready" : tab.status;
        controller.signal.addEventListener(
          "abort",
          () => {
            setResourceWorkspaceTabs((current) => current.map((item) => (item.id === tab.id && item.status === "loading" ? { ...item, status: previous } : item)));
          },
          { once: true },
        );
        drawerDirtyRef.current = false;
        setActiveResourceTabId(tab.id);
        setResourceWorkspaceTabs((current) => current.map((item) => (item.id === tab.id ? { ...item, status: "loading" } : item)));
      }
      if (activeCluster?.id !== cluster.id) {
        try {
          await openCluster(cluster);
        } catch {
          // openCluster has put the failure on screen. The tab has to leave
          // "loading", or it spins for as long as it stays open.
          if (!returningLogs && resourceActivationRef.current === requestId) {
            setResourceWorkspaceTabs((current) => current.map((item) => (item.id === tab.id ? { ...item, status: "unavailable" } : item)));
          }
          return false;
        }
      }
      if (returningLogs?.aborted || resourceActivationRef.current !== requestId) return false;
      if (!returningLogs) {
        keepCurrentSelection();
        setSelectedTarget(null);
        setSection(tab.section);
        setResourceTab(tab.resource);
      }
      try {
        const response = await api.resources(tab.clusterId, tab.resource, tab.namespace, returningLogs ? AbortSignal.any([controller.signal, returningLogs]) : controller.signal);
        if (returningLogs?.aborted || resourceActivationRef.current !== requestId) return false;
        // Only locators without a Kubernetes UID may resolve by name.
        const row = response.items.find((item) =>
          returningLogs
            ? resourceWorkspaceTabId(tab.clusterId, tab.resource, item) === tab.id
            : item.name === tab.row.name && String(item.namespace || "_cluster") === tab.namespace && matchesResourceUid(tab.row.uid, item.uid),
        );
        if (returningLogs) {
          // Returning a detached viewer leaves the old editor usable during the read.
          // An earlier discard decision cannot cover edits made in the meantime.
          if (!row || (drawerDirtyRef.current && (!discardApproved || editRevision !== drawerEditRevision?.current))) return false;
          drawerDirtyRef.current = false;
          pinNextSelectionRef.current = false;
          keepCurrentSelection();
          setActiveResourceTabId(latestTabs.current.some(({ id }) => id === tab.id) ? tab.id : null);
          setDrawerTabMemory((current) => rememberDrawerTab(current, tab.resource, "logs"));
          setSection(tab.section);
          setResourceTab(tab.resource);
        }
        setResourceWorkspaceTabs((current) =>
          current.map((item) => (item.id === tab.id ? { ...item, row: row ?? item.row, status: row ? "ready" : "not-found", drawerTab: returningLogs ? "logs" : item.drawerTab } : item)),
        );
        setSelectedTarget(row ? { clusterId: tab.clusterId, resource: tab.resource, row } : null);
        return Boolean(row);
      } catch (err) {
        if (returningLogs?.aborted || resourceActivationRef.current !== requestId) return false;
        if (!returningLogs) setResourceWorkspaceTabs((current) => current.map((item) => (item.id === tab.id ? { ...item, status: "unavailable" } : item)));
        setError(asErrorInfo(err));
        return false;
      }
    },
    [api, activeCluster?.id, clusters, keepCurrentSelection, openCluster, cancelLookup, cancelTabActivation, drawerDirtyRef, drawerEditRevision],
  );

  const activateResourceTab = useCallback((tab: ResourceWorkspaceTab) => confirmDrawerNavigation(() => showResourceTab(tab), tab.section), [confirmDrawerNavigation, showResourceTab]);

  const openLogsResource = useCallback(
    (target: ResourceWorkspaceTab, signal: AbortSignal, onOpened: (opened: boolean) => void) =>
      confirmDrawerNavigation(async () => {
        const opened = await showResourceTab(target, signal);
        if (!signal.aborted) onOpened(opened);
      }, target.section),
    [confirmDrawerNavigation, showResourceTab],
  );

  function showStartedForward() {
    // Forwarding is already active. Keep a pending edit visible until the user leaves.
    if (drawerDirtyRef.current) return;
    leaveActiveTab();
    cancelLookup?.();
    setSection("port-forwards");
    setResourceTab("port-forwards");
  }

  function requestDisconnect(cluster: Cluster) {
    if (cluster.id !== activeCluster?.id) return void disconnectCluster(cluster);
    confirmDrawerNavigation(() => {
      leaveActiveTab();
      cancelLookup?.();
      if (drawerDirtyRef.current) setSelectedTarget(null);
      void disconnectCluster(cluster);
    });
  }

  function closeResourceTab(id: string) {
    if (id === activeResourceTabId) confirmDrawerNavigation(() => removeResourceTab(id));
    else removeResourceTab(id);
  }

  function removeResourceTab(id: string) {
    const closingActiveTab = id === activeResourceTabId;
    const result = closeResourceWorkspaceTab(resourceWorkspaceTabs, activeResourceTabId, id);
    setResourceWorkspaceTabs(result.tabs);
    if (!closingActiveTab) return;
    cancelTabActivation();
    drawerDirtyRef.current = false;
    setActiveResourceTabId(result.activeId);
    const next = result.tabs.find((tab) => tab.id === result.activeId);
    if (next) void activateResourceTab(next);
    else setSelectedTarget(null);
  }

  function closeDisplayedResource() {
    if (activeResourceTabId) {
      closeResourceTab(activeResourceTabId);
      return;
    }
    confirmDrawerNavigation(() => {
      drawerDirtyRef.current = false;
      setSelectedTarget(null);
    });
  }

  function closeTransientDrawerFromBackground(event: ReactMouseEvent<HTMLDivElement>) {
    if (!selectedPod || activeResourceTabId) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.closest("button, a, input, select, textarea, table, [role], [data-tooltip], .drawer, .modal-overlay, .table-footer, .resource-table-header")) return;
    closeDisplayedResource();
  }

  function removeClusterResourceTabs(clusterId: string) {
    if (activeResourceWorkspaceTab?.clusterId === clusterId) cancelTabActivation();
    const remaining = latestTabs.current.filter((tab) => tab.clusterId !== clusterId);
    setResourceWorkspaceTabs((current) => current.filter((t) => t.clusterId !== clusterId));
    setActiveResourceTabId((current) => (remaining.some((tab) => tab.id === current) ? current : null));
  }

  const rememberResourceDrawerTab = useCallback((resource: string, drawerTab: string) => {
    setDrawerTabMemory((current) => rememberDrawerTab(current, resource, drawerTab));
  }, []);

  return {
    leaveActiveTab,
    resourceWorkspaceTabs,
    setResourceWorkspaceTabs,
    activeResourceTabId,
    setActiveResourceTabId,
    activeResourceWorkspaceTab,
    displayedResourceWorkspaceTab,
    activateResourceTab,
    openLogsResource,
    closeResourceTab,
    closeDisplayedResource,
    showStartedForward,
    requestDisconnect,
    closeTransientDrawerFromBackground,
    removeClusterResourceTabs,
    rememberResourceDrawerTab,
  };
}
