import { Pencil, Plus, Trash2 } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { PodTableViews } from "../hooks/usePodTableViews";

export interface PodViewsMenuOptions {
  controller: PodTableViews;
  t: (key: string) => string;
  locked: boolean;
}

type Edit = { type: "save" } | { type: "rename" | "delete"; name: string };

export function PodViewsMenu({ controller, t, locked, onClose }: PodViewsMenuOptions & { onClose: () => void }) {
  const [views, setViews] = useState(controller.load);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    root.current?.querySelector<HTMLElement>("input, button:not(:disabled)")?.focus();
  }, [edit]);

  function begin(next: Edit | null) {
    setError("");
    setName(next?.type === "rename" ? next.name : "");
    setEdit(next);
  }

  function submit() {
    if (!edit || locked) return;
    const result = edit.type === "delete" ? controller.remove(edit.name) : edit.type === "rename" ? controller.rename(edit.name, name) : controller.save(name);
    if (result.error) {
      setError(t("podViews." + result.error));
      return;
    }
    setViews(result.views);
    begin(null);
  }

  return (
    <div
      className="pod-views"
      ref={root}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <strong>{t("podViews.title")}</strong>
      {edit ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          {edit.type === "delete" ? (
            <span>
              {t("podViews.remove")} «{edit.name}»?
            </span>
          ) : (
            <input
              aria-label={t("podViews.name")}
              placeholder={t("podViews.name")}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setError("");
              }}
            />
          )}
          {error && <span role="alert">{error}</span>}
          <div className="pod-view-actions">
            <button type="button" onClick={() => begin(null)}>
              {t("common.cancel")}
            </button>
            <button type="submit" disabled={locked}>
              {edit.type === "delete" ? t("common.delete") : t("podViews.save")}
            </button>
          </div>
        </form>
      ) : (
        <>
          {views.map((view) => (
            <div className="pod-view-row" key={view.name}>
              <button
                type="button"
                title={view.name}
                disabled={locked}
                onClick={() => {
                  controller.apply(view);
                  onClose();
                }}
              >
                {view.name}
              </button>
              <button type="button" disabled={locked} aria-label={t("common.rename") + " " + view.name} onClick={() => begin({ type: "rename", name: view.name })}>
                <Pencil size={14} />
              </button>
              <button type="button" disabled={locked} aria-label={t("common.delete") + " " + view.name} onClick={() => begin({ type: "delete", name: view.name })}>
                <Trash2 size={14} />
              </button>
            </div>
          ))}
          <button type="button" disabled={locked} onClick={() => begin({ type: "save" })}>
            <Plus size={14} />
            {t("podViews.create")}
          </button>
          {controller.restore && (
            <button
              type="button"
              disabled={locked}
              onClick={() => {
                controller.restore?.();
                onClose();
              }}
            >
              {t("podViews.restore")}
            </button>
          )}
        </>
      )}
    </div>
  );
}
