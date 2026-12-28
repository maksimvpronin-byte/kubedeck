import { lazy, useLayoutEffect, useState } from "react";
import type { PodDrawerApi } from "../api/contracts";
import type { ResourceRow, Settings } from "../types";
import { type ResourceWorkspaceTab, resourceWorkspaceTabId } from "../utils/workspaceTabs";
import type { LogDock } from "./LogWorkspace";
import { LazySurface } from "./LazySurface";
import type { DrawerTab } from "./PodDrawerChrome";
import { ResourceWorkspaceTabs } from "./ResourceWorkspaceTabs";

const PodDrawer = lazy(() => import("./PodDrawer").then((module) => ({ default: module.PodDrawer })));

interface Props {
  api: PodDrawerApi | null;
  clusterId: string | null;
  clusterName?: string;
  width: number;
  tabs: ResourceWorkspaceTab[];
  activeTabId: string | null;
  activeTab: ResourceWorkspaceTab | null | undefined;
  displayedTab: ResourceWorkspaceTab | null | undefined;
  row: ResourceRow | null;
  resource: string;
  settings: Settings | undefined;
  t: (key: string) => string;
  onActivateTab: (tab: ResourceWorkspaceTab) => void;
  onCloseTab: (id: string) => void;
  onResize: (width: number) => void;
  onActionComplete: () => void;
  onOpenRelated: (resource: string, namespace: string, name: string, uid?: string) => void;
  onDeleteRelatedPods: (rows: ResourceRow[]) => void;
  onPortForwardStarted: () => void;
  onOpenTerminal: (pod: ResourceRow, containers: string[], container: string) => void;
  onOpenNodeSsh: (node: ResourceRow) => void;
  onNodeAction: (action: "cordon" | "uncordon" | "drain", rows: ResourceRow[]) => void;
  onDrawerTabChange: (tab: DrawerTab) => void;
  onLogDock: (dock: LogDock | null) => void;
  onDirtyChange: (dirty: boolean) => void;
  onClose: () => void;
}

// The right-hand column: the saved resource tabs, and under them either the
// drawer for the displayed object or the reason it is not there yet.
export function AppResourceWorkspace(props: Props) {
  const { api, clusterId, row, displayedTab, activeTab, resource, onLogDock } = props;
  const section = displayedTab?.section;
  const clusterName = props.clusterName ?? (displayedTab?.clusterId === clusterId ? displayedTab?.clusterName : undefined);
  const [logElement, setLogElement] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    onLogDock(
      row && clusterId && section
        ? {
            element: logElement?.isConnected ? logElement : null,
            target: {
              id: resourceWorkspaceTabId(clusterId, resource, row),
              clusterId,
              clusterName: clusterName ?? clusterId,
              section,
              resource,
              namespace: String(row.namespace || "_cluster"),
              row,
              drawerTab: "logs",
            },
          }
        : null,
    );
  }, [clusterId, clusterName, logElement, onLogDock, resource, row, section]);
  if (!props.tabs.length && !row) return null;

  return (
    <div className="resource-workspace" style={{ width: props.width }}>
      {props.tabs.length ? <ResourceWorkspaceTabs tabs={props.tabs} activeId={props.activeTabId} onActivate={props.onActivateTab} onClose={props.onCloseTab} t={props.t} /> : null}
      {activeTab?.status && activeTab.status !== "ready" && !row ? (
        <section className={`resource-workspace-status is-${activeTab.status}`} aria-live="polite">
          <div className="resource-workspace-status-card">
            <strong title={activeTab.row.name}>{activeTab.row.name}</strong>
            <h2>{props.t(`workspace.status.${activeTab.status}`)}</h2>
            {activeTab.status !== "loading" ? (
              <>
                <p>{props.t(`workspace.status.${activeTab.status}.hint`)}</p>
                <div className="resource-workspace-status-actions">
                  <button className="secondary-btn primary" type="button" onClick={() => props.onActivateTab(activeTab)}>
                    {props.t("common.retry")}
                  </button>
                  <button className="secondary-btn" type="button" onClick={() => props.onCloseTab(activeTab.id)}>
                    {props.t("workspace.closeTab")}
                  </button>
                </div>
              </>
            ) : null}
          </div>
        </section>
      ) : api && clusterId && row && displayedTab ? (
        <LazySurface resetKey={`drawer:${row.uid ?? row.name}`}>
          <PodDrawer
            api={api}
            clusterId={clusterId}
            clusterName={clusterName ?? clusterId}
            pod={row}
            resource={props.resource}
            canLogs={props.resource === "pods" || props.resource === "deployments" || props.resource === "deployments.apps"}
            width={props.width}
            onResize={props.onResize}
            onActionComplete={props.onActionComplete}
            onOpenRelated={props.onOpenRelated}
            onDeleteRelatedPods={props.onDeleteRelatedPods}
            workspaceTabs={props.tabs}
            currentWorkspaceTabId={displayedTab.id}
            onPortForwardStarted={props.onPortForwardStarted}
            onOpenTerminal={props.onOpenTerminal}
            onOpenNodeSsh={props.onOpenNodeSsh}
            onNodeAction={props.onNodeAction}
            initialTab={displayedTab.drawerTab as DrawerTab}
            onTabChange={props.onDrawerTabChange}
            logDockRef={setLogElement}
            onDirtyChange={props.onDirtyChange}
            onClose={props.onClose}
            copyLabel={props.t("error.copy")}
            settings={props.settings}
            t={props.t}
            labels={{ summary: props.t("drawer.summary"), yaml: props.t("drawer.yaml"), describe: props.t("drawer.describe"), logs: props.t("drawer.logs") }}
          />
        </LazySurface>
      ) : null}
    </div>
  );
}
