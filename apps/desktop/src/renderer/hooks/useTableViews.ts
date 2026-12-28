import { useState } from "react";
import { isAnnotationSortKey } from "../utils/annotationSort";
import { changeTableViews, loadTableViews, normalizeLayout, supportsTableViews, type TableLayout, type ViewResource } from "../utils/tableViews";
import type { ResourceTableColumn } from "../utils/resourceTableLayout";

export function useTableViews(resource: string, columns: ResourceTableColumn[], layout: TableLayout, apply: (next: TableLayout) => void) {
  const [originals, setOriginals] = useState<Partial<Record<ViewResource, TableLayout>>>({});
  if (!supportsTableViews(resource)) return null;
  const original = originals[resource];

  return {
    annotationSort: isAnnotationSortKey(layout.sortKey),
    load: () => loadTableViews(resource, columns),
    save: (name: string) => changeTableViews(resource, { type: "save", name, layout }, columns),
    rename: (name: string, newName: string) => changeTableViews(resource, { type: "rename", name, newName }, columns),
    remove: (name: string) => changeTableViews(resource, { type: "delete", name }, columns),
    apply(view: TableLayout) {
      // The session-only snapshot can preserve the original annotation sort.
      if (!original) setOriginals((previous) => ({ ...previous, [resource]: layout }));
      apply(normalizeLayout(view, columns));
    },
    restore: original ? () => apply(original) : null,
  };
}

export type TableViews = NonNullable<ReturnType<typeof useTableViews>>;
