import { ShieldAlert, X } from "lucide-react";
import { useEffect, useState } from "react";
import { normalizeClusterLabel } from "../../shared/clusterLabel";
import type { KubeconfigApi } from "../api/contracts";
import type { Cluster, ErrorInfo } from "../types";
import { asErrorInfo, isAbortError } from "../utils/errors";
import { ErrorPanel } from "./ErrorPanel";
import { ConfirmDialog } from "./ConfirmDialog";
import { YamlSourceEditor } from "./YamlSourceEditor";

interface Props {
  api: KubeconfigApi | null;
  cluster: Cluster | null;
  t: (key: string) => string;
  onClose: () => void;
  onSaved: (cluster: Cluster, cleanupFailed?: boolean) => void;
  editIdentity?: boolean;
  onSaveIdentity?: (cluster: Cluster, name: string, label: string) => Promise<boolean>;
  onDirtyChange?: (dirty: boolean) => void;
}

// The editor keeps "\n" whatever the file had, so a Windows kubeconfig in CRLF
// read as changed before a key was pressed and came back from a save in LF.
// The text is shown in "\n" and written back in the file's own line ending.
function editorText(content: string): string {
  return content.replace(/\r\n?/g, "\n");
}

function fileText(content: string, lineEnding: string): string {
  return lineEnding === "\n" ? content : content.replace(/\n/g, lineEnding);
}

// The kubeconfig holds cluster credentials: it is fetched only while the modal
// is open, kept in component state, and never persisted to UI state.
export function KubeconfigEditorModal({ api, cluster, t, onClose, onSaved, editIdentity = false, onSaveIdentity, onDirtyChange }: Props) {
  const [content, setContent] = useState("");
  const [loadedContent, setLoadedContent] = useState("");
  const [path, setPath] = useState("");
  const [lineEnding, setLineEnding] = useState("\n");
  const [editable, setEditable] = useState(false);
  const [typedName, setTypedName] = useState("");
  const [revision, setRevision] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ErrorInfo | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const [name, setName] = useState(cluster?.displayName ?? "");
  const [label, setLabel] = useState(cluster?.railLabel ?? "");
  const yamlChanged = content !== loadedContent;
  const identityChanged = editIdentity && (name.trim() !== cluster?.displayName || label !== (cluster?.railLabel ?? ""));
  const changed = Boolean(cluster && (yamlChanged || identityChanged));
  const confirmName = !editIdentity || yamlChanged;
  const canSave = Boolean(cluster && api && !saving && !loading && changed && (!editIdentity || name.trim()) && (!yamlChanged || (editable && revision && typedName.trim() === cluster.displayName)));

  useEffect(() => {
    onDirtyChange?.(changed || saving);
  }, [changed, saving, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  useEffect(() => {
    if (!api || !cluster) return undefined;
    setName(cluster.displayName);
    setLabel(cluster.railLabel ?? "");
    setEditable(false);
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    api
      .clusterKubeconfig(cluster.id, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        const text = editorText(result.content);
        setContent(text);
        setLoadedContent(text);
        setRevision(result.revision);
        setLineEnding(result.content.includes("\r\n") ? "\r\n" : "\n");
        setPath(result.path);
        setEditable(result.editable);
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setError(asErrorInfo(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
      setContent("");
      setLoadedContent("");
      setRevision("");
      setTypedName("");
      setPath("");
    };
  }, [api, cluster?.id]);

  if (!cluster) return null;

  function requestClose() {
    if (changed) setConfirmingDiscard(true);
    else onClose();
  }

  async function save() {
    if (!api || !cluster || !canSave) return;
    setSaving(true);
    setError(null);
    try {
      if (!yamlChanged) {
        if (onSaveIdentity && (await onSaveIdentity(cluster, name.trim(), label))) onClose();
        return;
      }
      const identity = identityChanged ? { displayName: name.trim(), railLabel: label } : undefined;
      const result = await api.saveClusterKubeconfig(cluster.id, fileText(content, lineEnding), typedName.trim(), revision, identity);
      setLoadedContent(content);
      setTypedName("");
      onSaved(result.cluster, result.cleanupFailed);
      onClose();
    } catch (err) {
      setError(asErrorInfo(err));
    } finally {
      setSaving(false);
    }
  }

  const editor = (
    <section
      onKeyDown={(event) => {
        if (event.key !== "Escape" || saving) return;
        event.preventDefault();
        event.stopPropagation();
        requestClose();
      }}
      className={editIdentity ? "kubeconfig-modal kubeconfig-modal-unified" : "kubeconfig-modal"}
      role="dialog"
      aria-modal="true"
      aria-labelledby="kubeconfig-title"
    >
      <header>
        <h2 id="kubeconfig-title">{`${t(editIdentity ? "clusters.editTitle" : "kubeconfig.title")} — ${cluster.displayName}`}</h2>
        <button className="icon-button" onClick={requestClose} disabled={saving} title={t("common.close")} aria-label={t("common.close")}>
          <X size={16} />
        </button>
      </header>
      <div className="kubeconfig-body">
        <p className="kubeconfig-warning">
          <ShieldAlert size={15} aria-hidden="true" />
          <span>{t("kubeconfig.credentialsWarning")}</span>
        </p>
        <p className="muted small kubeconfig-path" title={path}>
          {path}
        </p>
        <ErrorPanel error={error} copyLabel={t("error.copy")} t={t} />
        {editIdentity ? <h3>{t("kubeconfig.title")}</h3> : null}
        {!editable && !loading ? <p className="kubeconfig-readonly">{t("kubeconfig.readOnly")}</p> : null}
        {loading ? (
          <div className="panel-loading" role="status">
            {t("common.loading")}
          </div>
        ) : (
          <YamlSourceEditor value={content} readOnly={!editable || saving} ariaLabel={t("kubeconfig.title")} onChange={setContent} />
        )}
        {editIdentity ? (
          <div className="kubeconfig-identity">
            <label className="confirm-field">
              {t("clusters.name")}
              <input value={name} disabled={saving} onChange={(event) => setName(event.target.value)} />
            </label>
            <label className="confirm-field">
              {t("clusters.railLabel")}
              <span className="cluster-manager-label-field">
                <input
                  value={label}
                  disabled={saving}
                  placeholder={normalizeClusterLabel(name) || "?"}
                  aria-describedby="kubeconfig-label-hint"
                  onChange={(event) => setLabel(normalizeClusterLabel(event.target.value))}
                />
                <span className="cluster-manager-label" aria-hidden="true">
                  {label || normalizeClusterLabel(name) || "?"}
                </span>
              </span>
              <small className="muted" id="kubeconfig-label-hint">
                {t("clusters.railLabelHint")}
              </small>
            </label>
          </div>
        ) : null}
      </div>
      <footer>
        {confirmName ? (
          <label className="kubeconfig-confirm">
            {t("kubeconfig.confirm")}
            <input value={typedName} placeholder={cluster.displayName} disabled={!editable || saving} onChange={(event) => setTypedName(event.target.value)} />
          </label>
        ) : null}
        <div className="kubeconfig-actions">
          <button onClick={requestClose} disabled={saving}>
            {t("common.cancel")}
          </button>
          <button className="primary" onClick={() => void save()} disabled={!canSave}>
            {saving ? t("kubeconfig.saving") : t(editIdentity ? "clusters.saveChanges" : "kubeconfig.save")}
          </button>
        </div>
      </footer>
    </section>
  );

  return (
    <>
      <div className="modal-backdrop" role="presentation">
        {editor}
      </div>
      <ConfirmDialog
        request={confirmingDiscard ? { title: t("common.unsavedTitle"), message: t("kubeconfig.discard"), confirmLabel: t("common.discardChanges"), onConfirm: onClose } : null}
        t={t}
        onClose={() => setConfirmingDiscard(false)}
      />
    </>
  );
}
