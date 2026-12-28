import { loadUiState, readUiState, saveUiState } from "../uiState";
import { MIN_COLUMN_WIDTH, normalizeColumnOrder, normalizeHiddenColumns, type ResourceTableColumn } from "./resourceTableLayout";
import { columnSortMetrics } from "./resourceTableSortMetrics";

export interface TableLayout {
  columnOrder: string[];
  hiddenColumns: string[];
  columnWidths: Record<string, number>;
  fillWidth: boolean;
  sortKey: string;
  sortDirection: 1 | -1;
}

export interface PodTableView extends TableLayout {
  name: string;
}

export function normalizeLayout(layout: TableLayout, columns: ResourceTableColumn[]): TableLayout {
  const columnOrder = normalizeColumnOrder(layout.columnOrder, columns);
  const hiddenColumns = normalizeHiddenColumns(layout.hiddenColumns, columns);
  const visible = columnOrder.filter((key) => !hiddenColumns.includes(key));
  const canSort = visible.some((key) => key === layout.sortKey || columnSortMetrics(key).some((metric) => metric.key === layout.sortKey));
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
    sortKey: canSort ? layout.sortKey : (visible[0] ?? "name"),
    sortDirection: canSort && layout.sortDirection === -1 ? -1 : 1,
  };
}

function decodeViews(raw: unknown, columns: ResourceTableColumn[]): PodTableView[] {
  if (!Array.isArray(raw)) return [];
  const views: PodTableView[] = [];
  for (const entry of raw) {
    const name = typeof entry?.name === "string" ? entry.name.trim() : "";
    if (!name || views.some((view) => view.name === name)) continue;
    if (!Array.isArray(entry.columnOrder) || !Array.isArray(entry.hiddenColumns) || !entry.columnWidths || typeof entry.columnWidths !== "object" || Array.isArray(entry.columnWidths)) continue;
    views.push({ name, ...normalizeLayout(entry, columns) });
  }
  return views;
}

export function loadPodTableViews(columns: ResourceTableColumn[]) {
  return decodeViews(loadUiState().podTableViews, columns);
}

type ViewChange = { type: "save"; name: string; layout: TableLayout } | { type: "rename"; name: string; newName: string } | { type: "delete"; name: string };

export function changePodTableViews(change: ViewChange, columns: ResourceTableColumn[]) {
  const state = readUiState();
  if (!state) return { error: "storage" } as const;
  const views = decodeViews(state.podTableViews, columns);
  const name = (change.type === "rename" ? change.newName : change.name).trim();
  if (!name) return { error: "empty" } as const;
  const index = change.type === "save" ? -1 : views.findIndex((view) => view.name === change.name);
  if (change.type !== "save" && index < 0) return { error: "missing" } as const;
  if (views.some((view, i) => i !== index && view.name === name)) return { error: "duplicate" } as const;
  if (change.type === "delete") views.splice(index, 1);
  else if (change.type === "rename") views[index].name = name;
  else views.push({ name, ...normalizeLayout(change.layout, columns) });
  if (!saveUiState({ ...state, podTableViews: views })) return { error: "storage" } as const;
  return { views } as const;
}
