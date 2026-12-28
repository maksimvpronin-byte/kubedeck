export interface ResourceTableColumn {
  key: string;
  label: string;
  // Present in the columns menu, absent from the table until someone ticks it.
  defaultHidden?: boolean;
  keepVisibleWhenCompact?: boolean;
}

export const MIN_COLUMN_WIDTH = 48;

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
