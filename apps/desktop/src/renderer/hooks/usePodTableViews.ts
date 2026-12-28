import { useState } from "react";
import { changePodTableViews, loadPodTableViews, normalizeLayout, type TableLayout } from "../utils/podTableViews";
import type { ResourceTableColumn } from "../utils/resourceTableLayout";

export function usePodTableViews(enabled: boolean, columns: ResourceTableColumn[], layout: TableLayout, apply: (next: TableLayout) => void) {
  const [original, setOriginal] = useState<TableLayout | null>(null);
  if (!enabled) return null;

  return {
    load: () => loadPodTableViews(columns),
    save: (name: string) => changePodTableViews({ type: "save", name, layout }, columns),
    rename: (name: string, newName: string) => changePodTableViews({ type: "rename", name, newName }, columns),
    remove: (name: string) => changePodTableViews({ type: "delete", name }, columns),
    apply(view: TableLayout) {
      if (!original) setOriginal(normalizeLayout(layout, columns));
      apply(normalizeLayout(view, columns));
    },
    restore: original ? () => apply(normalizeLayout(original, columns)) : null,
  };
}

export type PodTableViews = NonNullable<ReturnType<typeof usePodTableViews>>;
