import { Check, Copy, Eye, EyeOff, Lock, Save } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { formatBytes as sharedBytes } from "../../shared/formatQuantity";
import type { SecretApi } from "../api/contracts";
import { useAsyncActionFeedback } from "../hooks/useAsyncActionFeedback";
import { type SubmittedKey, useSecretDrafts } from "../hooks/useSecretDrafts";
import type { ErrorInfo, ResourceRow, SecretKeyInfo, SecretKeysResponse } from "../types";
import { toErrorInfo } from "../utils/errors";
import { matchesResourceUid } from "../utils/kubeResources";
import { canonicalSecretBase64, decodeSecretText, encodeSecretText } from "../utils/secretCodec";
import { AsyncActionButton } from "./AsyncActionButton";
import { ErrorPanel } from "./ErrorPanel";

interface Props {
  onDirtyChange?: (value: boolean) => void;
  api: SecretApi;
  clusterId: string;
  row: ResourceRow;
  copyLabel: string;
  t: (key: string) => string;
}

type ValueMode = "base64" | "text";
type KeyNote = "copied" | "saved";

// A value longer than this opens folded to a few lines.
const LONG_VALUE_CHARS = 240;

// Each value is on screen as the manifest holds it, base64, and ready to edit;
// the eye decodes it to text (audited), Save writes it at once. An edit that
// is not saved is dropped when the Secret is left: nothing asks about it.
export function SecretTab(props: Props) {
  const { clusterId, row } = props;
  return <SecretEditor key={JSON.stringify([clusterId, row.namespace, row.name, row.uid])} {...props} />;
}

function SecretEditor({ onDirtyChange, api, clusterId, row, copyLabel, t }: Props) {
  const namespace = String(row.namespace || "");
  const name = row.name;
  const [response, setResponse] = useState<SecretKeysResponse | null>(null);
  const [error, setError] = useState<ErrorInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [modes, setModes] = useState<Record<string, ValueMode>>({});
  // Keys decoded once already in this load, so toggling back and forth is
  // audited once rather than on every press.
  const [decodedKeys, setDecodedKeys] = useState<Record<string, true>>({});
  const [decodingKey, setDecodingKey] = useState("");
  const { drafts, edit, revert, reconcile, clear, detachDrafts } = useSecretDrafts();
  useLayoutEffect(() => {
    onDirtyChange?.(drafts.size > 0);
  }, [drafts, onDirtyChange]);
  useLayoutEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const [expanded, setExpanded] = useState<Record<string, true>>({});
  const [notes, setNotes] = useState<Record<string, KeyNote>>({});
  const [awaitingRefresh, setAwaitingRefresh] = useState<SubmittedKey>();
  const [savingKey, setSavingKey] = useState("");
  const noteTimers = useRef<Record<string, number>>({});
  const fieldIdPrefix = useId();
  const generation = useRef(0);
  const refreshFeedback = useAsyncActionFeedback();

  useEffect(() => {
    const controller = new AbortController();
    void loadSecret(controller.signal);
    return () => {
      generation.current++;
      controller.abort();
    };
  }, [api, clusterId, namespace, name]);

  useEffect(
    () => () => {
      Object.values(noteTimers.current).forEach((timer) => window.clearTimeout(timer));
      noteTimers.current = {};
    },
    [],
  );

  function handleSecretError(err: unknown, discard = false) {
    const info = toErrorInfo(err);
    const denied = /forbidden|unauthorized|permission denied|access denied|not.found|cannot get resource|\b(?:403|401|404)\b/i.test([info.code, info.message, info.rawStderr, String(err)].join(" "));
    if (discard || info.code === "SECRET_REPLACED" || (denied && info.code !== "SECRET_KEY_NOT_FOUND")) {
      generation.current++;
      setLoading(false);
      setResponse(null);
      resetValueState(discard || info.code === "SECRET_REPLACED");
    }
    setError(info);
  }

  function resetValueState(detach = false) {
    setAwaitingRefresh(undefined);
    if (!detach) clear();
    else detachDrafts();
    Object.values(noteTimers.current).forEach((timer) => window.clearTimeout(timer));
    noteTimers.current = {};
    setModes({});
    setDecodedKeys({});
    setDecodingKey("");
    setExpanded({});
    setNotes({});
    setSavingKey("");
  }

  async function loadSecret(signal?: AbortSignal, submitted = awaitingRefresh) {
    if (!namespace) return false;
    const identity = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const data = await api.secretKeys(clusterId, namespace, name, signal);
      if (signal?.aborted || generation.current !== identity) return false;
      if (!matchesResourceUid(row.uid, data.uid) || (response?.uid && response.uid !== data.uid)) {
        handleSecretError(new Error(t("secret.replaced")), true);
        return false;
      }
      setAwaitingRefresh(undefined);
      setResponse(data);
      setSavingKey("");
      setDecodingKey("");
      setDecodedKeys({});
      setModes({});
      setNotes({});
      for (const timer of Object.values(noteTimers.current)) window.clearTimeout(timer);
      noteTimers.current = {};
      const verified = reconcile(data.keys, submitted);
      if (submitted && verified) setNote(submitted.key, "saved");
      return true;
    } catch (err) {
      if (signal?.aborted || generation.current !== identity) return false;
      setSavingKey("");
      setDecodingKey("");
      setAwaitingRefresh(submitted);
      handleSecretError(err);
      return false;
    } finally {
      if (!signal?.aborted && generation.current === identity) setLoading(false);
    }
  }

  function setNote(key: string, note: KeyNote | null) {
    if (noteTimers.current[key]) window.clearTimeout(noteTimers.current[key]);
    delete noteTimers.current[key];
    setNotes((current) => (note ? { ...current, [key]: note } : without(current, key)));
    if (note === "copied") noteTimers.current[key] = window.setTimeout(() => setNote(key, null), 1600);
  }

  async function toggleMode(item: SecretKeyInfo) {
    const key = item.key;
    if ((own(modes, key) ?? "base64") === "text") {
      setModes((current) => ({ ...current, [key]: "base64" }));
      return;
    }
    if (!own(decodedKeys, key)) {
      // Decoding is what the audit log records; the value itself is already here.
      const identity = generation.current;
      setDecodingKey(key);
      setError(null);
      try {
        if (!response?.uid || !response.resourceVersion) throw new Error(t("secret.changedBeforeReveal"));
        const revealed = await api.revealSecret(clusterId, namespace, name, key, { uid: response.uid, resourceVersion: response.resourceVersion });
        if (revealed.key !== key || revealed.binary || item.encoded === null || decodeSecretText(item.encoded) !== revealed.value) throw new Error(t("secret.changedBeforeReveal"));
      } catch (err) {
        if (generation.current === identity) handleSecretError(err);
        return;
      } finally {
        if (generation.current === identity) setDecodingKey("");
      }
      if (generation.current !== identity) return;
      setDecodedKeys((current) => ({ ...current, [key]: true }));
    }
    setModes((current) => ({ ...current, [key]: "text" }));
  }

  function changeValue(key: string, mode: ValueMode, value: string) {
    setNote(key, null);
    // Textareas normalize line endings. Preserve the current byte convention.
    const original = response?.keys.find((item) => item.key === key)?.encoded;
    const previous = drafts.get(key)?.encoded ?? original;
    const text = mode === "text" && previous ? decodeSecretText(previous) : null;
    const eol = text?.match(/\r\n|\r|\n/)?.[0] ?? (mode === "text" && original ? decodeSecretText(original)?.match(/\r\n|\r|\n/)?.[0] : undefined) ?? "\n";
    const encoded = mode === "text" ? encodeSecretText(value.replace(/\r\n|\r|\n/g, eol)) : canonicalSecretBase64(value);
    edit(key, original ?? null, encoded, value);
  }

  async function copyValue(key: string, text: string) {
    const identity = generation.current;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      if (identity === generation.current) setError(toErrorInfo(new Error(t("secret.copyFailed"))));
      return;
    }
    if (identity !== generation.current) return;
    setNote(key, "copied");
    try {
      await api.auditSecretCopy(clusterId, namespace, name, key);
    } catch {
      // Copy must not fail just because audit logging failed.
    }
  }

  async function saveValue(key: string, encoded: string) {
    if (awaitingRefresh || !response?.uid || !response.resourceVersion || loading) return;
    const identity = generation.current;
    setSavingKey(key);
    setError(null);
    try {
      await api.updateSecret(clusterId, namespace, name, key, encoded, { uid: response.uid, resourceVersion: response.resourceVersion });
      if (generation.current !== identity) return;
      await loadSecret(undefined, { key, encoded });
    } catch (err) {
      if (generation.current === identity) handleSecretError(err);
    } finally {
      if (generation.current === identity) setSavingKey("");
    }
  }

  const keys = response?.keys ?? [];
  const liveKeys = new Set(keys.map((item) => item.key));
  const missing: SecretKeyInfo[] = Array.from(drafts.keys())
    .filter((key) => !liveKeys.has(key))
    .map((key) => ({ key, encoded: null, encodedBytes: 0, decodedBytes: 0, utf8: true, binary: false, validBase64: true }));
  const immutable = Boolean(response?.immutable);

  return (
    <div className="drawer-panel-stack secret-tab">
      <div className="drawer-filterbar">
        <div className="secret-meta">
          <span>
            {t("secret.type")}: <strong>{response?.type || "—"}</strong>
          </span>
          <span>
            {t("secret.keys")}: <strong>{keys.length}</strong>
          </span>
          {immutable ? <span className="secret-immutable">{t("secret.immutable")}</span> : null}
          <span className="secret-audit-note">
            <Lock size={12} aria-hidden="true" />
            {t("secret.auditNote")}
          </span>
        </div>
        <AsyncActionButton
          className="icon-text"
          phase={refreshFeedback.phase}
          labels={{
            idle: t("secret.refreshKeys"),
            pending: t("secret.refreshingKeys"),
            success: t("secret.keysUpdated"),
            error: t("common.refreshFailed"),
          }}
          disabled={loading || Boolean(savingKey)}
          onClick={() => void refreshFeedback.run(() => loadSecret())}
        />
      </div>

      {awaitingRefresh ? <div role="status">{t("secret.refreshAfterSave")}</div> : null}
      {loading && !response ? <div className="muted">{t("secret.loadingKeys")}</div> : null}
      <ErrorPanel error={error} copyLabel={copyLabel} t={t} />

      {!loading && !error && response && keys.length === 0 && !missing.length ? (
        <div className="empty-state">
          <strong>{t("secret.noKeys")}</strong>
          <p>{t("secret.noKeysHint")}</p>
        </div>
      ) : null}

      <div className="secret-key-list">
        {[...keys, ...missing].map((item) => {
          const removed = !liveKeys.has(item.key);
          const key = item.key;
          const fieldId = `${fieldIdPrefix}-${key}`;
          const original = item.encoded;
          const draft = drafts.get(key);
          const editedValue = draft?.encoded;
          const current = editedValue ?? original;
          const typedInvalid = draft?.invalid;
          const textual = item.validBase64 && !item.binary && item.utf8;
          const currentText = current !== null && textual ? decodeSecretText(current) : null;
          const mode: ValueMode = (own(modes, key) ?? "base64") === "text" && currentText !== null && typedInvalid === undefined ? "text" : "base64";
          const mixedLines = mode === "text" && new Set(currentText?.match(/\r\n|\r|\n/g) ?? []).size > 1;
          const shown = mode === "text" ? (currentText ?? "") : (typedInvalid ?? current ?? "");
          const dirty = Boolean(draft);
          const conflicted = draft?.conflict;
          const canSave =
            !removed && !awaitingRefresh && !loading && !conflicted && Boolean(response?.uid && response.resourceVersion) && !immutable && dirty && typedInvalid === undefined && savingKey === "";
          const storedInvalid = !item.validBase64 && !dirty;
          const canToggle = !loading && original !== null && typedInvalid === undefined && (mode === "text" || currentText !== null) && decodingKey !== key;
          const long = shown.length > LONG_VALUE_CHARS || shown.split("\n").length > 3;
          const note = own(notes, key);
          const isExpanded = Boolean(own(expanded, key));
          const chip = mode === "text" ? t("secret.chipText") : storedInvalid ? t("secret.chipAsIs") : "base64";
          const fieldState = typedInvalid !== undefined || storedInvalid ? " is-invalid" : dirty ? " is-dirty" : "";
          const toggleLabel =
            mode === "text"
              ? t("secret.showBase64")
              : !item.validBase64 || typedInvalid !== undefined
                ? t("secret.notBase64")
                : !textual || currentText === null
                  ? t("secret.base64Only")
                  : t("secret.decode");
          return (
            <article className="secret-key-row" key={key} data-key={key}>
              <header>
                <label htmlFor={fieldId}>{key}</label>
                <span className={item.validBase64 ? "secret-key-meta" : "secret-key-meta is-invalid"}>{removed ? t("secret.removedKey") : keyMeta(item, t)}</span>
              </header>
              <div className="secret-key-body">
                {original === null && !dirty ? (
                  <div className="secret-value-placeholder">{t("secret.tooLarge").replace("{size}", formatBytes(item.decodedBytes || item.encodedBytes))}</div>
                ) : (
                  <div className={`secret-value-field${fieldState}`}>
                    <span className={`secret-format-chip is-${mode === "text" ? "text" : storedInvalid ? "invalid" : "base64"}`}>{chip}</span>
                    <div className="secret-value-text">
                      {mixedLines ? <small>{t("secret.mixedLines")}</small> : null}
                      <textarea
                        id={fieldId}
                        className={long && !isExpanded ? "is-folded" : undefined}
                        spellCheck={false}
                        // Read-only while its own save is out: the reload that
                        // follows replaces the draft, and anything typed in
                        // between would be lost with it.
                        readOnly={mixedLines || removed || immutable || loading || savingKey === key || awaitingRefresh?.key === key}
                        value={shown}
                        onChange={(event) => changeValue(key, mode, event.target.value)}
                      />
                      {long ? (
                        <button type="button" className="link-button" onClick={() => setExpanded((open) => (own(open, key) ? without(open, key) : { ...open, [key]: true }))}>
                          {isExpanded ? t("secret.collapse") : t("secret.showAll")}
                        </button>
                      ) : null}
                    </div>
                  </div>
                )}
                <div className="secret-key-actions">
                  <button
                    type="button"
                    className={mode === "text" ? "icon-button is-active" : "icon-button"}
                    aria-label={toggleLabel}
                    title={toggleLabel}
                    aria-pressed={mode === "text"}
                    disabled={!canToggle}
                    onClick={() => void toggleMode(item)}
                  >
                    {mode === "text" ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={mode === "text" ? t("secret.copyText") : t("secret.copyBase64")}
                    title={mode === "text" ? t("secret.copyText") : t("secret.copyBase64")}
                    disabled={original === null && !dirty}
                    onClick={() => void copyValue(key, shown)}
                  >
                    {note === "copied" ? <Check size={16} /> : <Copy size={16} />}
                  </button>
                  {immutable ? null : (
                    <button
                      type="button"
                      className={canSave ? "icon-button primary" : "icon-button"}
                      aria-label={t("secret.save")}
                      title={dirty ? t("secret.save") : t("secret.noChanges")}
                      disabled={!canSave}
                      onClick={() => {
                        if (current !== null) void saveValue(key, current);
                      }}
                    >
                      <Save size={16} />
                    </button>
                  )}
                </div>
              </div>
              {dirty ? (
                <div className="secret-key-note">
                  <span className={typedInvalid !== undefined ? "is-error" : undefined}>
                    {conflicted ? t("secret.conflict") : typedInvalid !== undefined ? t("secret.invalidDraft") : mode === "text" ? t("secret.changedText") : t("secret.changedBase64")}
                  </span>
                  <button type="button" className="link-button" disabled={savingKey === key || awaitingRefresh?.key === key} onClick={() => revert(key)}>
                    {t("secret.revert")}
                  </button>
                </div>
              ) : storedInvalid && !immutable ? (
                <div className="secret-key-note">{t("secret.storedInvalid")}</div>
              ) : note ? (
                <div className="secret-key-note is-success">{note === "saved" ? t("secret.saved") : mode === "text" ? t("secret.copiedText") : t("secret.copiedBase64")}</div>
              ) : null}
            </article>
          );
        })}
      </div>
    </div>
  );
}

function keyMeta(item: SecretKeyInfo, t: (key: string) => string) {
  if (!item.validBase64) return t("secret.invalidBase64");
  const kind = item.binary ? t("secret.binaryLike") : item.utf8 ? t("secret.textKind") : t("secret.notUtf8");
  return `${formatBytes(item.decodedBytes)} · ${kind}`;
}

// Secret keys are arbitrary: "constructor" or "toString" read through a plain
// index find Object.prototype's functions, and a function where a value was
// expected took the drawer down.
function own<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function without<T>(record: Record<string, T>, key: string) {
  if (!Object.hasOwn(record, key)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

const formatBytes = (value: number) => (value < 0 ? "0 B" : sharedBytes(value, { digits: 1, fallback: "0 B" }));
