import { useState } from "react";
import { GripVertical, Plus } from "lucide-react";
import { normalizeClusterLabel } from "../../shared/clusterLabel";
import type { Cluster } from "../types";

export function moveCluster(clusters: Cluster[], fromIndex: number, toIndex: number): Cluster[] {
  if (fromIndex < 0 || fromIndex >= clusters.length || toIndex < 0 || toIndex >= clusters.length || fromIndex === toIndex) {
    return clusters;
  }
  const next = [...clusters];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function ClusterPanel(props: {
  clusters: Cluster[];
  activeCluster: Cluster | null;
  openingClusterId: string | null;
  importKubeconfig: () => void;
  openCluster: (cluster: Cluster) => void;
  editingClusterId?: string;
  hidden?: boolean;
  connectedClusterIds?: string[];
  removeCluster: (cluster: Cluster) => void;
  editKubeconfig: (cluster: Cluster) => void;
  reorderClusters: (clusters: Cluster[]) => void | Promise<void>;
  reorderingClusters: boolean;
  t: (key: string) => string;
}) {
  const [draggedClusterId, setDraggedClusterId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const actionsDisabled = props.reorderingClusters;
  const connectedIds = new Set(props.connectedClusterIds ?? []);
  const { t } = props;

  const move = (fromIndex: number, toIndex: number) => {
    const next = moveCluster(props.clusters, fromIndex, toIndex);
    if (next !== props.clusters) void props.reorderClusters(next);
  };

  const drop = (targetIndex: number) => {
    const fromIndex = props.clusters.findIndex((cluster) => cluster.id === draggedClusterId);
    setDraggedClusterId(null);
    setDropTargetId(null);
    if (fromIndex >= 0) move(fromIndex, targetIndex);
  };

  return (
    <section className="cluster-panel cluster-manager" hidden={props.hidden}>
      <header>
        <div>
          <h2>{t("clusters.title")}</h2>
          <p className="muted">{t("clusters.openHint")}</p>
        </div>
        <button type="button" className="icon-text primary" onClick={props.importKubeconfig} disabled={actionsDisabled}>
          <Plus size={15} aria-hidden />
          {t("clusters.import")}
        </button>
      </header>
      {props.clusters.length === 0 ? <p className="muted">{t("clusters.empty")}</p> : null}
      <div className="cluster-manager-content">
        <div className="cluster-manager-list">
          {props.clusters.length > 0 ? (
            <div className="cluster-manager-grid cluster-manager-head" aria-hidden="true">
              <span />
              <span>{t("clusters.name")}</span>
              <span>{t("clusters.railLabel")}</span>
              <span>{t("clusters.status")}</span>
              <span />
            </div>
          ) : null}
          {props.clusters.map((cluster, index) => {
            const connected = connectedIds.has(cluster.id);
            const opening = props.openingClusterId === cluster.id;
            const disabled = actionsDisabled || opening;
            const label = cluster.railLabel || normalizeClusterLabel(cluster.displayName) || "?";
            return (
              <article
                key={cluster.id}
                className={[
                  "cluster-manager-row",
                  props.editingClusterId === cluster.id ? "is-editing" : "",
                  props.activeCluster?.id === cluster.id ? "is-current" : "",
                  draggedClusterId === cluster.id ? "is-dragging" : "",
                  dropTargetId === cluster.id ? "is-drop-target" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                onDragOver={(event) => {
                  if (actionsDisabled || !draggedClusterId) return;
                  event.preventDefault();
                  setDropTargetId(cluster.id);
                }}
                onDragLeave={() => setDropTargetId((current) => (current === cluster.id ? null : current))}
                onDrop={(event) => {
                  event.preventDefault();
                  if (!actionsDisabled) drop(index);
                }}
              >
                <div
                  className="cluster-manager-grid"
                  tabIndex={disabled || props.editingClusterId ? -1 : 0}
                  role="group"
                  aria-label={`${cluster.displayName}. ${t("clusters.openHint")}`}
                  aria-keyshortcuts="Enter"
                  onDoubleClick={(event) => {
                    if (!disabled && !props.editingClusterId && !(event.target as HTMLElement).closest("button")) props.openCluster(cluster);
                  }}
                  onKeyDown={(event) => {
                    if (event.target === event.currentTarget && event.key === "Enter" && !disabled && !props.editingClusterId) {
                      event.preventDefault();
                      props.openCluster(cluster);
                    }
                  }}
                >
                  <button
                    type="button"
                    className="cluster-drag-handle"
                    draggable={!actionsDisabled}
                    disabled={actionsDisabled}
                    aria-label={t("clusters.drag")}
                    title={t("clusters.drag")}
                    aria-keyshortcuts="ArrowUp ArrowDown"
                    onKeyDown={(event) => {
                      if (actionsDisabled || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
                      event.preventDefault();
                      move(index, index + (event.key === "ArrowUp" ? -1 : 1));
                    }}
                    onDragStart={(event) => {
                      setDraggedClusterId(cluster.id);
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", cluster.id);
                    }}
                    onDragEnd={() => {
                      setDraggedClusterId(null);
                      setDropTargetId(null);
                    }}
                  >
                    <GripVertical size={16} aria-hidden />
                  </button>
                  <div className="cluster-card-info">
                    <strong title={cluster.displayName}>{cluster.displayName}</strong>
                    {cluster.server ? <small title={cluster.server}>{cluster.server}</small> : null}
                  </div>
                  <span className="cluster-manager-label" aria-label={`${t("clusters.railLabel")}: ${label}`}>
                    {label}
                  </span>
                  <span className={`cluster-manager-status${connected ? " connected" : ""}`}>
                    <i aria-hidden />
                    {opening ? t("clusters.opening") : t(connected ? "clusters.connected" : "clusters.disconnected")}
                  </span>
                  <div className="cluster-manager-actions">
                    <button type="button" disabled={disabled || Boolean(props.editingClusterId)} onClick={() => props.editKubeconfig(cluster)}>
                      {t("clusters.edit")}
                    </button>
                    <button type="button" className="danger" disabled={disabled || Boolean(props.editingClusterId)} onClick={() => props.removeCluster(cluster)}>
                      {t("clusters.remove")}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
