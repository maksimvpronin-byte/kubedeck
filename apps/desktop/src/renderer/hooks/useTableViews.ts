import { useState } from "react";
import { changeTableViews, loadTableViews, normalizeLayout, supportsTableViews, type TableLayout, type ViewResource } from "../utils/tableViews";
import type { ResourceTableColumn } from "../utils/resourceTableLayout";

export function useTableViews(resource: string, columns: ResourceTableColumn[], layout: TableLayout, apply: (next: TableLayout) => void) {
  const [originals, setOriginals] = useState<Partial<Record<ViewResource, TableLayout>>>({});
  if (!supportsTableViews(resource)) return null;
  const original = originals[resource];

  return {
    load: () => loadTableViews(resource, columns),
    save: (name: string) => changeTableViews(resource, { type: "save", name, layout }, columns),
    rename: (name: string, newName: string) => changeTableViews(resource, { type: "rename", name, newName }, columns),
    remove: (name: string) => changeTableViews(resource, { type: "delete", name }, columns),
    apply(view: TableLayout) {
      if (!original) setOriginals((previous) => ({ ...previous, [resource]: normalizeLayout(layout, columns) }));
      apply(normalizeLayout(view, columns));
    },
    restore: original ? () => apply(normalizeLayout(original, columns)) : null,
  };
}

export type TableViews = NonNullable<ReturnType<typeof useTableViews>>;
