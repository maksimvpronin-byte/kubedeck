import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, MouseEvent as ReactMouseEvent, MutableRefObject, SetStateAction } from "react";
import type { ApiClient } from "../api";
import type { SelectedResourceTarget } from "./useResourceNavigation";
import type { Cluster, ErrorInfo, NavigationGuard, ResourceRow, Section } from "../types";
import { asErrorInfo } from "../utils/errors";
import {
  closeResourceWorkspaceTab,
  type DrawerTabMemory,
  drawerTabForResource,
  rememberDrawerTab,
  resourceWorkspaceTabId,
  upsertResourceWorkspaceTab,
  type ResourceWorkspaceTab,
} from "../utils/workspaceTabs";

interface Options {
  api: ApiClient | null;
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
  openCluster: (cluster: Cluster) => Promise<void> | void;
  drawerDirtyRef: MutableRefObject<boolean>;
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
  drawerDirtyRef,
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
      const controller = new AbortController();
      pendingActivation.current = controller;
      if (!returningLogs) {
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
        const hasUid = Boolean(tab.row.uid && !tab.row.uid.includes(":"));
        const row = response.items.find((item) =>
          returningLogs
            ? resourceWorkspaceTabId(tab.clusterId, tab.resource, item) === tab.id
            : item.name === tab.row.name && String(item.namespace || "_cluster") === tab.namespace && (!hasUid || item.uid === tab.row.uid),
        );
        if (returningLogs) {
          if (!row) return false;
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
    [api, activeCluster?.id, clusters, keepCurrentSelection, openCluster, cancelLookup, cancelTabActivation],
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
    const remaining = resourceWorkspaceTabs.filter((tab) => tab.clusterId !== clusterId);
    setResourceWorkspaceTabs(remaining);
    setActiveResourceTabId((current) => (remaining.some((tab) => tab.id === current) ? current : (remaining[0]?.id ?? null)));
  }

  const rememberResourceDrawerTab = useCallback((resource: string, drawerTab: string) => {
    setDrawerTabMemory((current) => rememberDrawerTab(current, resource, drawerTab));
  }, []);

  return {
    cancelTabActivation,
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
    closeTransientDrawerFromBackground,
    removeClusterResourceTabs,
    rememberResourceDrawerTab,
  };
}
