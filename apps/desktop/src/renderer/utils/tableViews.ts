import { loadUiState, readUiState, saveUiState, type UiState } from "../uiState";
import { ANNOTATION_COLUMN_KEY } from "./annotationSort";
import { MIN_COLUMN_WIDTH, normalizeColumnOrder, normalizeHiddenColumns, type ResourceTableColumn } from "./resourceTableLayout";
import { columnSortMetrics } from "./resourceTableSortMetrics";

const VIEW_RESOURCES = ["pods", "deployments", "statefulsets", "daemonsets", "nodes", "services"] as const;
export type ViewResource = (typeof VIEW_RESOURCES)[number];

export function supportsTableViews(resource: string): resource is ViewResource {
  return VIEW_RESOURCES.some((key) => key === resource);
}

export interface TableLayout {
  columnOrder: string[];
  hiddenColumns: string[];
  columnWidths: Record<string, number>;
  fillWidth: boolean;
  sortKey: string;
  sortDirection: 1 | -1;
}

export interface SavedTableView extends TableLayout {
  name: string;
}

export function normalizeLayout(layout: TableLayout, columns: ResourceTableColumn[]): TableLayout {
  const columnOrder = normalizeColumnOrder(layout.columnOrder, columns);
  const hiddenColumns = normalizeHiddenColumns(layout.hiddenColumns, columns);
  const visible = columnOrder.filter((key) => !hiddenColumns.includes(key));
  const canSort = visible.some((key) => key === layout.sortKey || columnSortMetrics(key).some((metric) => metric.key === layout.sortKey));
  const fallback = visible.find((key) => key !== ANNOTATION_COLUMN_KEY) ?? visible[0] ?? "name";
  const columnWidths: Record<string, number> = {};
  for (const key of columnOrder) {
    const width = layout.columnWidths[key];
    if (Number.isFinite(width) && width >= MIN_COLUMN_WIDTH) columnWidths[key] = width;
  }
  // Only persist explicit user preferences, never rows, filter text or selection.
  return {
    columnOrder,
    hiddenColumns,
    columnWidths,
    fillWidth: layout.fillWidth === true,
    sortKey: canSort ? layout.sortKey : (columnSortMetrics(fallback)[0]?.key ?? fallback),
    sortDirection: canSort && layout.sortDirection === -1 ? -1 : 1,
  };
}

function decodeViews(raw: unknown, columns: ResourceTableColumn[]): SavedTableView[] {
  if (!Array.isArray(raw)) return [];
  const views: SavedTableView[] = [];
  for (const entry of raw) {
    const name = typeof entry?.name === "string" ? entry.name.trim() : "";
    if (!name || views.some((view) => view.name === name)) continue;
    if (!Array.isArray(entry.columnOrder) || !Array.isArray(entry.hiddenColumns) || !entry.columnWidths || typeof entry.columnWidths !== "object" || Array.isArray(entry.columnWidths)) continue;
    views.push({ name, ...normalizeLayout(entry, columns) });
  }
  return views;
}

function viewsFor(state: UiState, resource: ViewResource, columns: ResourceTableColumn[]) {
  const legacy = resource === "pods" && !Object.hasOwn(state.tableViews ?? {}, "pods");
  return decodeViews(legacy ? state.podTableViews : state.tableViews?.[resource], columns);
}

export function loadTableViews(resource: ViewResource, columns: ResourceTableColumn[]) {
  return viewsFor(loadUiState(), resource, columns);
}

type ViewChange = { type: "save"; name: string; layout: TableLayout } | { type: "rename"; name: string; newName: string } | { type: "delete"; name: string };

export function changeTableViews(resource: ViewResource, change: ViewChange, columns: ResourceTableColumn[]) {
  const state = readUiState();
  if (!state) return { error: "storage" } as const;
  const views = viewsFor(state, resource, columns);
  const name = (change.type === "rename" ? change.newName : change.name).trim();
  if (!name) return { error: "empty" } as const;
  const index = change.type === "save" ? -1 : views.findIndex((view) => view.name === change.name);
  if (change.type !== "save" && index < 0) return { error: "missing" } as const;
  if (views.some((view, i) => i !== index && view.name === name)) return { error: "duplicate" } as const;
  if (change.type === "delete") views.splice(index, 1);
  else if (change.type === "rename") views[index].name = name;
  else views.push({ name, ...normalizeLayout(change.layout, columns) });
  const next = { ...state, tableViews: { ...state.tableViews, [resource]: views } };
  if (resource === "pods") delete next.podTableViews;
  if (!saveUiState(next)) return { error: "storage" } as const;
  return { views } as const;
}
