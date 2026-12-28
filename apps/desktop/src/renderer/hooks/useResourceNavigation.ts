import { useCallback, useEffect, useRef } from "react";
import type { Dispatch, SetStateAction } from "react";
import { namespaceExclusions, namespaceRequestScope } from "../../shared/namespaceScope";
import type { ResourceListApi } from "../api/contracts";
import { resourceTree, sectionForResource } from "../navigation";
import type { Cluster, ErrorInfo, NavigationGuard, ResourceDefinition, ResourceRow, Section } from "../types";
import { asErrorInfo, isAbortError } from "../utils/errors";
import { findResourceDefinition, namespaceInScope, sameResourceIdentity } from "../utils/kubeResources";

export interface ResourceNavigationTarget {
  resource: string;
  section: Section;
  namespace: string;
  clusterScoped: boolean;
}

export interface SelectedResourceTarget {
  clusterId: string;
  resource: string;
  row: ResourceRow;
}

export function currentSelectedResourceTarget(target: SelectedResourceTarget | null, clusterId: string | undefined, resource: string) {
  return target && target.clusterId === clusterId && target.resource === resource ? target : null;
}

export function resolveResourceNavigationTarget(
  locator: ResourceRow,
  selectedResource: string,
  resourceTab: string,
  namespace: string,
  rememberedNamespaces: string[],
  definitions: ResourceDefinition[],
): ResourceNavigationTarget | null {
  const resource = String(locator.resource || selectedResource || resourceTab);
  if (!resource) return null;
  const definition = findResourceDefinition(definitions, resource);
  const clusterScoped = definition ? !definition.namespaced : ["nodes", "namespaces", "clusterroles", "clusterrolebindings", "persistentvolumes", "storageclasses"].includes(resource);
  const locatorNamespace = String(locator.namespace || "");
  const nextNamespace = clusterScoped
    ? "_cluster"
    : locatorNamespace && locatorNamespace !== "_cluster"
      ? locatorNamespace === "all"
        ? "=all"
        : locatorNamespace
      : namespace === "_cluster"
        ? namespaceRequestScope(rememberedNamespaces)
        : namespace.startsWith("!")
          ? "all"
          : namespace || "all";
  return {
    resource,
    section: sectionForResource(resource) ?? (locator.crdInstance ? "crd" : "workloads"),
    namespace: nextNamespace,
    clusterScoped,
  };
}

interface Options {
  api: ResourceListApi | null;
  activeCluster: Cluster | null;
  resourceTab: string;
  selectedTarget: SelectedResourceTarget | null;
  namespace: string;
  selectedNamespaces: string[];
  rememberedNamespaces: string[];
  resourceDefinitions: ResourceDefinition[];
  rows: Record<string, ResourceRow[]>;
  setRows: Dispatch<SetStateAction<Record<string, ResourceRow[]>>>;
  setSelectedTarget: Dispatch<SetStateAction<SelectedResourceTarget | null>>;
  setResourceTab: Dispatch<SetStateAction<string>>;
  setSection: Dispatch<SetStateAction<Section>>;
  setExpandedSections: Dispatch<SetStateAction<Set<string>>>;
  setNamespaceSelection: (next: string | string[]) => void;
  setError: Dispatch<SetStateAction<ErrorInfo | null>>;
  drawerDirtyRef?: { current: boolean };
  canNavigate?: NavigationGuard;
  onLeaveTab?: () => void;
}

export function useResourceNavigation(options: Options) {
  const {
    api,
    activeCluster,
    resourceTab,
    selectedTarget,
    namespace,
    selectedNamespaces,
    rememberedNamespaces,
    resourceDefinitions,
    rows,
    setRows,
    setSelectedTarget,
    setResourceTab,
    setSection,
    setExpandedSections,
    setNamespaceSelection,
    setError,
    canNavigate,
    drawerDirtyRef,
    onLeaveTab,
  } = options;
  const keepSelectionRef = useRef(false);
  const navigationRequestRef = useRef(0);
  const navigationAbortRef = useRef<AbortController | null>(null);

  const cancelResourceNavigation = useCallback(() => {
    navigationRequestRef.current += 1;
    navigationAbortRef.current?.abort();
    navigationAbortRef.current = null;
  }, []);

  useEffect(() => () => cancelResourceNavigation(), [cancelResourceNavigation, activeCluster?.id]);
  useEffect(() => {
    if (!selectedTarget || selectedTarget.clusterId !== activeCluster?.id) return;
    const latest = (rows[selectedTarget.resource] ?? []).find(
      (row) => (row.uid && row.uid === selectedTarget.row.uid) || (row.name === selectedTarget.row.name && String(row.namespace ?? "") === String(selectedTarget.row.namespace ?? "")),
    );
    if (latest && latest !== selectedTarget.row) {
      setSelectedTarget((current) => {
        if (!current || current.clusterId !== selectedTarget.clusterId || current.resource !== selectedTarget.resource || !sameResourceIdentity(current.row, selectedTarget.row)) return current;
        // A locator can have a synthetic ID until its first lookup completes.
        // A selected resource with a real UID must never follow a reused name.
        if (!sameResourceIdentity(current.row, latest)) return drawerDirtyRef?.current ? current : null;
        return { ...current, row: latest };
      });
    }
  }, [activeCluster?.id, rows, selectedTarget, setSelectedTarget, drawerDirtyRef]);

  const showResourceLocator = useCallback(
    async (locator: ResourceRow, target: ResourceNavigationTarget) => {
      if (!api || !activeCluster) {
        setSelectedTarget(null);
        return;
      }

      onLeaveTab?.();
      const requestId = navigationRequestRef.current + 1;
      navigationRequestRef.current = requestId;
      navigationAbortRef.current?.abort();
      const controller = new AbortController();
      navigationAbortRef.current = controller;

      setSection(target.section);
      if (resourceTree[target.section]) setExpandedSections((current) => new Set(current).add(target.section));
      keepSelectionRef.current = true;
      setResourceTab(target.resource);
      setSelectedTarget(null);

      // The namespaced scope that is on screen — or the one hidden behind a
      // cluster-scoped resource — is what the user picked in the selector.
      const activeSelection = selectedNamespaces.includes("_cluster") ? (rememberedNamespaces.length ? rememberedNamespaces : ["all"]) : selectedNamespaces;
      // Opening a resource from Search, Events or Related narrows the selector
      // only when the current scope cannot show the target. Narrowing on every
      // jump silently replaced an "All namespaces" or multi-namespace selection
      // with a single namespace, and that replacement was then remembered.
      const needsNarrowerScope = !target.clusterScoped && target.namespace !== "all" && !namespaceInScope(activeSelection, target.namespace === "=all" ? "all" : target.namespace);
      const nextSelection = needsNarrowerScope ? [target.namespace] : activeSelection;
      if (target.clusterScoped) setNamespaceSelection("_cluster");
      else if (needsNarrowerScope || selectedNamespaces.includes("_cluster")) setNamespaceSelection(nextSelection);

      // The lookup only has to find the target row. Its rows may replace the
      // table when they cover the same scope the selector ends up showing;
      // otherwise the scope-aware loader fills the table for the full selection.
      const isExcluding = namespaceExclusions(nextSelection).length > 0;
      const lookupNamespace = nextSelection.includes("all") ? "all" : nextSelection.length === 1 && !isExcluding ? nextSelection[0] : target.namespace;
      const lookupCoversSelection = !isExcluding && (nextSelection.includes("all") || (nextSelection.length === 1 && nextSelection[0] === lookupNamespace));

      try {
        const response = await api.resources(activeCluster.id, target.resource, target.clusterScoped ? target.namespace : lookupNamespace, controller.signal);
        if (controller.signal.aborted || navigationRequestRef.current !== requestId) return;
        const found = response.items.find((item) => sameResourceIdentity(target.clusterScoped ? { ...locator, namespace: "_cluster" } : locator, item));
        if (target.clusterScoped || lookupCoversSelection) setRows((current) => ({ ...current, [target.resource]: response.items }));
        if (found) {
          setSelectedTarget({ clusterId: activeCluster.id, resource: target.resource, row: found });
          setError(null);
          return;
        }
        setError({
          code: "PARTIAL_RESULT",
          message: `${target.resource}/${String(locator.name || "unknown")} could not be opened. It may have been deleted, replaced or filtered by namespace.`,
          rawStderr: "",
          commandPreview: "",
        });
      } catch (error) {
        if (controller.signal.aborted || navigationRequestRef.current !== requestId || isAbortError(error)) return;
        setError(asErrorInfo(error));
      } finally {
        if (navigationRequestRef.current === requestId && navigationAbortRef.current === controller) navigationAbortRef.current = null;
      }
    },
    [api, activeCluster, rememberedNamespaces, onLeaveTab, selectedNamespaces, setSection, setExpandedSections, setResourceTab, setSelectedTarget, setNamespaceSelection, setRows, setError],
  );

  const openResourceLocator = useCallback(
    async (locator: ResourceRow) => {
      const target = resolveResourceNavigationTarget(locator, selectedTarget?.resource ?? resourceTab, resourceTab, namespace, rememberedNamespaces, resourceDefinitions);
      if (!target) return;
      const proceed = () => showResourceLocator(locator, target);
      await (canNavigate ? canNavigate(proceed, target.section) : proceed());
    },
    [canNavigate, showResourceLocator, selectedTarget?.resource, resourceTab, namespace, rememberedNamespaces, resourceDefinitions],
  );

  const openRelatedResource = useCallback(
    async (resource: string, relatedNamespace: string, name: string, uid?: string) => {
      await openResourceLocator({
        uid: uid || `${resource}:${relatedNamespace || "_cluster"}:${name}`,
        resource,
        namespace: relatedNamespace || "_cluster",
        name,
      });
    },
    [openResourceLocator],
  );

  const changeNamespaceSelection = useCallback(
    (next: string | string[]) => {
      const proceed = () => {
        cancelResourceNavigation();
        onLeaveTab?.();
        keepSelectionRef.current = false;
        setNamespaceSelection(next);
      };
      if (canNavigate) return canNavigate(proceed);
      proceed();
    },
    [cancelResourceNavigation, onLeaveTab, setNamespaceSelection, canNavigate],
  );

  const consumeKeepSelection = useCallback(() => {
    const value = keepSelectionRef.current;
    keepSelectionRef.current = false;
    return value;
  }, []);

  const keepCurrentSelection = useCallback(() => {
    keepSelectionRef.current = true;
  }, []);

  return {
    openResourceLocator,
    openRelatedResource,
    changeNamespaceSelection,
    consumeKeepSelection,
    keepCurrentSelection,
    cancelResourceNavigation,
  };
}
