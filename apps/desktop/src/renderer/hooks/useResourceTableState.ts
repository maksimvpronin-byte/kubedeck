import { useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent } from "react";
import type { ResourceRow } from "../types";
import { annotationKeyFromSortKey, annotationValue, isAnnotationSortKey } from "../utils/annotationSort";
import { loadUiState, saveUiState } from "../uiState";
import { sortKeyBelongsToColumn } from "../utils/resourceTableSortMetrics";
import { parseTimestamp } from "../utils/time";

export interface ResourceTableColumn {
  key: string;
  label: string;
  // Present in the columns menu, absent from the table until someone ticks it.
  defaultHidden?: boolean;
  keepVisibleWhenCompact?: boolean;
}

export const PAGE_SIZE_OPTIONS = [50, 100, 200, 500, 1000, 2000];
const DEFAULT_PAGE_SIZE = 200;
const COMPACT_TABLE_WIDTH = 920;
const NARROW_TABLE_WIDTH = 760;
// Narrow enough for Ready or Age once fitted to what they hold; a column fitted
// to its content is never allowed wider than the maximum.
export const MIN_COLUMN_WIDTH = 48;
export const MAX_FITTED_COLUMN_WIDTH = 480;
// Built once. `String.prototype.localeCompare` with options rebuilds the
// collator behind every single comparison, and sorting a table of a few
// thousand rows is tens of thousands of comparisons on every refresh.
const ROW_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const COMPACT_HIDDEN_COLUMNS = new Set(["ready", "cpuUsage", "memoryUsage", "ports", "clusterIp", "externalIp", "labels", "conditions", "reason", "statusMessage", "containerProblems"]);
const NARROW_HIDDEN_COLUMNS = new Set(["node", "storageClass", "accessModes", "capacity"]);

export function rowKey(row: ResourceRow) {
  return row.uid || `${row.namespace ?? "_cluster"}-${row.name}`;
}

// A refresh replaces the rows, and whatever is selected has to lose the rows
// that are gone. Returning a new Set unconditionally made React re-render the
// whole table a second time on every refresh - including the usual case of
// nothing being selected at all, where there is nothing to prune.
export function pruneSelection(selected: Set<string>, rows: ResourceRow[]): Set<string> {
  if (selected.size === 0) return selected;
  const rowKeys = new Set(rows.map(rowKey));
  const kept = Array.from(selected).filter((key) => rowKeys.has(key));
  return kept.length === selected.size ? selected : new Set(kept);
}

export function orderColumns(columns: ResourceTableColumn[], order: string[]) {
  const byKey = new Map(columns.map((column) => [column.key, column]));
  const ordered = order.flatMap((key) => {
    const column = byKey.get(key);
    if (!column) return [];
    byKey.delete(key);
    return [column];
  });
  return [...ordered, ...columns.filter((column) => byKey.has(column.key))];
}

export function normalizeColumnOrder(order: string[], columns: ResourceTableColumn[]) {
  return orderColumns(columns, order).map((column) => column.key);
}

export function defaultHiddenColumns(columns: ResourceTableColumn[]) {
  return columns.filter((column) => column.defaultHidden).map((column) => column.key);
}

export function normalizeHiddenColumns(hidden: string[], columns: ResourceTableColumn[]) {
  const known = new Set(columns.map((column) => column.key));
  const normalized = Array.from(new Set(hidden.filter((key) => known.has(key))));
  return normalized.length >= columns.length ? normalized.slice(0, -1) : normalized;
}

export function moveColumnKey(order: string[], sourceKey: string, targetKey: string) {
  const current = order.filter((key) => key !== sourceKey);
  const targetIndex = current.indexOf(targetKey);
  if (targetIndex < 0) return order;
  return [...current.slice(0, targetIndex), sourceKey, ...current.slice(targetIndex)];
}

export function resourceTablePreferencePatch(stateKey: string, columns: ResourceTableColumn[], columnWidths: Record<string, number>, columnOrder: string[], hiddenColumns: string[]) {
  return {
    columnWidths: { [stateKey]: columnWidths },
    columnOrders: { [stateKey]: normalizeColumnOrder(columnOrder, columns) },
    hiddenColumns: { [stateKey]: normalizeHiddenColumns(hiddenColumns, columns) },
  };
}

export function compareRows(left: ResourceRow, right: ResourceRow, key: string) {
  if (key === "createdAt") return parseTimestamp(left.createdAt) - parseTimestamp(right.createdAt);
  if (isAnnotationSortKey(key)) {
    const name = annotationKeyFromSortKey(key);
    const leftAnnotation = annotationValue(left, name);
    const rightAnnotation = annotationValue(right, name);
    // A node that does not carry the annotation has nothing to compare with,
    // and belongs at the low end the way a missing metric does, so descending
    // puts those rows last.
    if (!leftAnnotation || !rightAnnotation) return leftAnnotation ? 1 : rightAnnotation ? -1 : 0;
    return ROW_COLLATOR.compare(leftAnnotation, rightAnnotation);
  }
  const leftValue = key === "phase" ? canonicalPhase(left) : key === "status" && Array.isArray(left.nodeConditions) ? nodeConditionLabels(left) : left[key];
  const rightValue = key === "phase" ? canonicalPhase(right) : key === "status" && Array.isArray(right.nodeConditions) ? nodeConditionLabels(right) : right[key];
  // A usage metric is missing whenever metrics-server or the kubelet did not
  // answer for that row. Comparing it as text would scatter those rows through
  // the order; they belong at the low end, so descending puts them last.
  if (typeof leftValue === "number" || typeof rightValue === "number") {
    if (typeof leftValue !== "number") return typeof rightValue === "number" ? -1 : 0;
    if (typeof rightValue !== "number") return 1;
    return leftValue - rightValue;
  }
  return ROW_COLLATOR.compare(String(leftValue ?? ""), String(rightValue ?? ""));
}

function compactColumnWidth(key: string, narrow: boolean) {
  const widths: Record<string, number> = {
    namespace: narrow ? 94 : 104,
    name: narrow ? 150 : 168,
    phase: 96,
    restarts: 132,
    createdAt: 96,
    node: 116,
    message: narrow ? 180 : 220,
    reason: narrow ? 120 : 140,
    type: 100,
  };
  return widths[key] ?? (narrow ? 96 : 110);
}

function defaultColumnWidth(key: string) {
  const widths: Record<string, number> = {
    namespace: 120,
    name: 180,
    containers: 132,
    restarts: 132,
    message: 260,
    labels: 180,
    createdAt: 110,
    node: 140,
    ports: 140,
    clusterIp: 120,
    reason: 150,
    cpuUsage: 80,
    memoryUsage: 100,
    nodeResources: 260,
    podResources: 260,
    labelsText: 240,
    roles: 150,
    nodeAnnotations: 150,
    status: 180,
    namespaceResources: 260,
  };
  return widths[key] ?? 120;
}

export function useResourceTableState(rows: ResourceRow[], columns: ResourceTableColumn[], stateKey: string) {
  const tableRef = useRef<HTMLElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState(stateKey === "events" ? "createdAt" : (columns[0]?.key ?? "name"));
  const [sortDirection, setSortDirection] = useState<1 | -1>(stateKey === "events" ? -1 : 1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pageIndex, setPageIndex] = useState(0);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>(() => loadUiState().columnWidths?.[stateKey] ?? {});
  const [columnOrder, setColumnOrder] = useState<string[]>(() => normalizeColumnOrder(loadUiState().columnOrders?.[stateKey] ?? [], columns));
  const [hiddenColumns, setHiddenColumns] = useState<string[]>(() => normalizeHiddenColumns(loadUiState().hiddenColumns?.[stateKey] ?? defaultHiddenColumns(columns), columns));
  const [draggedColumn, setDraggedColumn] = useState("");
  const [dragOverColumn, setDragOverColumn] = useState("");
  // Compact: the table is as wide as its columns, whatever the monitor. Filling
  // the width is a choice made per table, as the columns are.
  const [fillWidth, setFillWidth] = useState(() => loadUiState().tableFillWidth?.[stateKey] === true);
  // One table serves every resource tab, and switching tabs only changes this
  // key. The widths, order and hidden set above were read for the tab the table
  // opened on, so without this a switch kept showing - and then saved under the
  // new tab's key - the columns of the previous one, and what a tab was left
  // with did not survive a restart.
  const [loadedStateKey, setLoadedStateKey] = useState(stateKey);
  if (loadedStateKey !== stateKey) {
    const saved = loadUiState();
    setLoadedStateKey(stateKey);
    // The filter and the sort belong to the table they were set on: "nginx"
    // typed on Pods left Nodes empty behind "no rows match".
    setQuery("");
    setSortKey(columns[0]?.key ?? "name");
    setSortDirection(1);
    setColumnWidths(saved.columnWidths?.[stateKey] ?? {});
    setFillWidth(saved.tableFillWidth?.[stateKey] === true);
    setColumnOrder(normalizeColumnOrder(saved.columnOrders?.[stateKey] ?? [], columns));
    setHiddenColumns(normalizeHiddenColumns(saved.hiddenColumns?.[stateKey] ?? defaultHiddenColumns(columns), columns));
  }
  const pendingSave = useRef<(() => void) | null>(null);

  useEffect(() => {
    const element = tableRef.current;
    if (!element) return undefined;
    const update = () => setContainerWidth(element.getBoundingClientRect().width);
    update();
    const observer = new ResizeObserver((entries) => {
      if (entries[0]) setContainerWidth(entries[0].contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const compact = containerWidth > 0 && containerWidth < COMPACT_TABLE_WIDTH;
  const narrow = containerWidth > 0 && containerWidth < NARROW_TABLE_WIDTH;
  const orderedColumns = useMemo(() => orderColumns(columns, columnOrder), [columns, columnOrder]);
  const hiddenColumnSet = useMemo(() => new Set(hiddenColumns), [hiddenColumns]);
  const userVisibleColumns = useMemo(() => {
    const filtered = orderedColumns.filter((column) => !hiddenColumnSet.has(column.key));
    return filtered.length ? filtered : orderedColumns.slice(0, 1);
  }, [orderedColumns, hiddenColumnSet]);
  const visibleColumns = useMemo(() => {
    if (!compact) return userVisibleColumns;
    const hidden = new Set(COMPACT_HIDDEN_COLUMNS);
    if (narrow) NARROW_HIDDEN_COLUMNS.forEach((key) => hidden.add(key));
    // A drawer can temporarily narrow the table. Keep its active sort visible.
    const filtered = userVisibleColumns.filter((column) => column.keepVisibleWhenCompact || !hidden.has(column.key) || sortKeyBelongsToColumn(column.key, sortKey));
    return filtered.length >= Math.min(3, userVisibleColumns.length) ? filtered : userVisibleColumns;
  }, [userVisibleColumns, compact, narrow, sortKey]);

  useEffect(() => {
    // A usage column sorts on one of its metrics, which is not a column key of
    // its own, so hiding an unrelated column must not reset the sort.
    if (visibleColumns.length && !visibleColumns.some((column) => sortKeyBelongsToColumn(column.key, sortKey)))
      setSortKey(visibleColumns.find((column) => column.key === "name")?.key ?? visibleColumns[0].key);
  }, [visibleColumns, sortKey]);
  // A column ticked just before the tab is switched or the table goes away is
  // still waiting on the timer below; it is written out instead of dropped.
  // This cleanup runs before the one that clears that timer.
  useEffect(() => () => pendingSave.current?.(), [stateKey]);
  useEffect(() => {
    const save = () => {
      pendingSave.current = null;
      const state = loadUiState();
      const patch = resourceTablePreferencePatch(stateKey, columns, columnWidths, columnOrder, hiddenColumns);
      saveUiState({
        ...state,
        columnWidths: { ...(state.columnWidths ?? {}), ...patch.columnWidths },
        columnOrders: { ...(state.columnOrders ?? {}), ...patch.columnOrders },
        hiddenColumns: { ...(state.hiddenColumns ?? {}), ...patch.hiddenColumns },
        tableFillWidth: { ...(state.tableFillWidth ?? {}), [stateKey]: fillWidth },
      });
    };
    pendingSave.current = save;
    const timer = window.setTimeout(save, 250);
    return () => window.clearTimeout(timer);
  }, [columnWidths, columnOrder, hiddenColumns, fillWidth, columns, stateKey]);
  useEffect(() => {
    setSelected((current) => pruneSelection(current, rows));
  }, [rows]);

  const visibleRows = useMemo(() => {
    const lower = query.trim().toLowerCase();
    const filtered = lower
      ? rows.filter((row) =>
          columns.some((column) =>
            String(
              column.key === "phase"
                ? canonicalPhase(row)
                : column.key === "restarts"
                  ? `${String(row.restarts ?? "")} ${String(row.oomKillDetails ?? "")}`
                  : column.key === "labelsText"
                    ? `${String(row.labelsText ?? "")} ${String(row.nodeLabelsSearch ?? "")}`
                    : column.key === "nodeAnnotations"
                      ? String(row.nodeAnnotationsSearch ?? "")
                      : column.key === "status"
                        ? `${String(row.status ?? "")} ${String(row.workloadConditionsText ?? "")} ${String(row.nodeConditionsText ?? "")}`
                        : (row[column.key] ?? ""),
            )
              .toLowerCase()
              .includes(lower),
          ),
        )
      : rows;
    return [...filtered].sort((left, right) => compareRows(left, right, sortKey) * sortDirection);
  }, [query, rows, sortKey, sortDirection, columns]);
  useEffect(() => setPageIndex(0), [query, sortKey, sortDirection, pageSize, stateKey]);
  useEffect(() => setPageIndex((current) => Math.min(current, Math.max(0, Math.ceil(visibleRows.length / pageSize) - 1))), [visibleRows.length, pageSize]);

  const totalPages = Math.max(1, Math.ceil(visibleRows.length / pageSize));
  const safePageIndex = Math.min(pageIndex, totalPages - 1);
  const pageStart = safePageIndex * pageSize;
  const renderedRows = useMemo(() => visibleRows.slice(pageStart, pageStart + pageSize), [visibleRows, pageStart, pageSize]);
  const selectedRows = useMemo(() => visibleRows.filter((row) => selected.has(rowKey(row))), [visibleRows, selected]);
  const selectedPageRows = useMemo(() => renderedRows.filter((row) => selected.has(rowKey(row))), [renderedRows, selected]);

  const widthFor = (column: ResourceTableColumn) => {
    const preferred = columnWidths[column.key] ?? defaultColumnWidth(column.key);
    return Math.max(MIN_COLUMN_WIDTH, compact ? Math.min(preferred, compactColumnWidth(column.key, narrow)) : preferred);
  };
  const changeSort = (key: string) => {
    if (key === sortKey) setSortDirection((current) => (current === 1 ? -1 : 1));
    else {
      setSortKey(key);
      setSortDirection(1);
    }
  };
  const toggleRow = (key: string) =>
    setSelected((current) => {
      const next = new Set(current);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  const setPageSelected = (checked: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      renderedRows.map(rowKey).forEach((key) => (checked ? next.add(key) : next.delete(key)));
      return next;
    });
  // From the width the column is drawn at, which is not always the one kept for
  // it: a compact table that does not fit draws text columns no wider than
  // their text.
  const startColumnResize = (event: ReactMouseEvent, column: ResourceTableColumn, drawnWidth?: number) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = drawnWidth ?? widthFor(column);
    const move = (moveEvent: MouseEvent) => setColumnWidths((current) => ({ ...current, [column.key]: Math.max(MIN_COLUMN_WIDTH, startWidth + moveEvent.clientX - startX) }));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up, { once: true });
  };
  const startColumnDrag = (event: ReactDragEvent<HTMLTableCellElement>, column: ResourceTableColumn) => {
    setDraggedColumn(column.key);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", column.key);
  };
  const dropColumn = (event: ReactDragEvent<HTMLTableCellElement>, target: ResourceTableColumn) => {
    event.preventDefault();
    const source = event.dataTransfer.getData("text/plain") || draggedColumn;
    setDraggedColumn("");
    setDragOverColumn("");
    if (source && source !== target.key)
      setColumnOrder(
        moveColumnKey(
          orderColumns(columns, columnOrder).map((column) => column.key),
          source,
          target.key,
        ),
      );
  };
  const toggleColumn = (column: ResourceTableColumn) => {
    const visibleCount = columns.length - hiddenColumns.filter((key) => columns.some((item) => item.key === key)).length;
    if (!hiddenColumnSet.has(column.key) && visibleCount <= 1) return;
    setHiddenColumns((current) => (current.includes(column.key) ? current.filter((key) => key !== column.key) : [...current, column.key]));
  };
  const resetColumns = () => {
    setColumnWidths({});
    setColumnOrder([]);
    setHiddenColumns(defaultHiddenColumns(columns));
    setFillWidth(false);
  };
  // Widths measured from what the columns hold, kept within bounds.
  const applyFittedWidths = (widths: Record<string, number>) => {
    const fitted = Object.fromEntries(Object.entries(widths).map(([key, width]) => [key, Math.round(Math.min(MAX_FITTED_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, width)))]));
    if (Object.keys(fitted).length) setColumnWidths((current) => ({ ...current, ...fitted }));
  };

  return {
    tableRef,
    fillWidth,
    setFillWidth,
    applyFittedWidths,
    query,
    setQuery,
    sortKey,
    sortDirection,
    selected,
    setSelected,
    pageSize,
    setPageSize,
    setPageIndex,
    columnWidths,
    orderedColumns,
    hiddenColumns,
    visibleColumns,
    visibleRows,
    renderedRows,
    selectedRows,
    selectedPageRows,
    totalPages,
    safePageIndex,
    pageStart,
    draggedColumn,
    setDraggedColumn,
    dragOverColumn,
    setDragOverColumn,
    widthFor,
    changeSort,
    toggleRow,
    setPageSelected,
    startColumnResize,
    startColumnDrag,
    dropColumn,
    toggleColumn,
    resetColumns,
  };
}

// What a node's Status cell shows, worst first. Sorting on the plain status put
// a node under MemoryPressure among the healthy ones, both being "Ready".
function nodeConditionLabels(row: ResourceRow) {
  return (row.nodeConditions as Array<{ label?: unknown }>).map((condition) => String(condition?.label ?? "")).join(", ");
}

export function canonicalPhase(row: ResourceRow) {
  if (row.deletionTimestamp) return "Terminating";
  const value = String(row.phase || "Unknown")
    .trim()
    .toLowerCase();
  if (value === "completed") return "Succeeded";
  if (value === "running") return "Running";
  if (value === "pending") return "Pending";
  if (value === "succeeded") return "Succeeded";
  if (value === "failed") return "Failed";
  if (value === "terminating") return "Terminating";
  return "Unknown";
}
