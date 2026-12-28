import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { LlmTabApi } from "../api/contracts";
import type { ErrorInfo, LlmAnalyzeResourceRequest, RelatedLink, ResourceRow, Settings, UsageHistoryResponse } from "../types";
import { toErrorInfo } from "../utils/errors";
import { hasResourceUid } from "../utils/kubeResources";
import { verifyManifestUid } from "../utils/manifestIdentity";
import { ErrorPanel } from "./ErrorPanel";

interface Props {
  api: LlmTabApi;
  clusterId: string;
  resource: string;
  row: ResourceRow;
  settings?: Settings;
  yaml: string;
  describe: string;
  events: ResourceRow[];
  relatedLinks: RelatedLink[];
  usageHistory?: UsageHistoryResponse | null;
  loading: boolean;
  answer: string;
  model: string;
  elapsedMs: number;
  contextChars: number;
  truncated: boolean;
  error: ErrorInfo | null;
  copyLabel: string;
  t: (key: string) => string;
  onLoadingChange: (value: boolean) => void;
  onAnswer: (value: { answer: string; model: string; elapsedMs: number; contextChars: number; truncated: boolean }) => void;
  onError: (error: ErrorInfo | null) => void;
  onCopy: (text: string, message: string) => void;
}

export function LlmTab({
  api,
  clusterId,
  resource,
  row,
  settings,
  yaml,
  describe,
  events,
  relatedLinks,
  usageHistory = null,
  loading,
  answer,
  model,
  elapsedMs,
  contextChars,
  truncated,
  error,
  copyLabel,
  t,
  onLoadingChange,
  onAnswer,
  onError,
  onCopy,
}: Props) {
  const [promptPreviewOpen, setPromptPreviewOpen] = useState(false);
  const [promptPreviewLoading, setPromptPreviewLoading] = useState(false);
  const [promptPreview, setPromptPreview] = useState("");
  // The drawer is not remounted for the next object. An analysis takes tens of
  // seconds, and one that answered after the drawer had moved on put its answer
  // - and its "done" - under the next object's name; an open prompt preview
  // stayed with it too. Whatever comes back for an object no longer shown is
  // dropped.
  // The UID too: an object deleted and recreated under the same name is another object.
  const objectKey = `${clusterId}\u0000${resource}\u0000${String(row.namespace ?? "")}\u0000${row.name}\u0000${String(row.uid ?? "")}`;
  const visit = useMemo(() => ({ objectKey }), [objectKey]);
  const objectKeyRef = useRef(visit);
  objectKeyRef.current = visit;
  const collection = useRef<AbortController | null>(null);
  useLayoutEffect(
    () => () => {
      collection.current?.abort();
      collection.current = null;
    },
    [visit],
  );
  const [previewKey, setPreviewKey] = useState(objectKey);
  if (previewKey !== objectKey) {
    setPreviewKey(objectKey);
    setPromptPreviewOpen(false);
    setPromptPreview("");
    setPromptPreviewLoading(false);
  }

  const llm = settings?.llm;
  const configured = Boolean(llm?.enabled && llm.baseUrl && llm.model);
  const busy = loading || promptPreviewLoading;

  async function buildFreshRequest(signal: AbortSignal): Promise<LlmAnalyzeResourceRequest> {
    const namespace = typeof row.namespace === "string" && row.namespace ? row.namespace : "_cluster";
    const name = row.name;
    const [freshDescribe, freshEvents, freshRelated] = await Promise.all([
      safeText(api.resourceText(clusterId, resource, namespace, name, "describe", signal), describe),
      safeItems(api.resourceEvents(clusterId, resource, namespace, name, signal), events),
      safeItems(api.relatedResources(clusterId, resource, namespace, name, signal, row.uid), relatedLinks),
    ]);

    // Verify the live identity after collecting the name-based context.
    signal.throwIfAborted();
    const read = api.resourceText(clusterId, resource, namespace, name, "yaml", signal);
    const freshYaml = hasResourceUid(row.uid) ? await read : await safeText(read, yaml);
    verifyManifestUid(row.uid, freshYaml);
    return {
      clusterId,
      resource,
      kind: typeof row.kind === "string" ? row.kind : resource,
      namespace,
      name,
      resourceObject: { ...row },
      yaml: freshYaml,
      events: freshEvents,
      describe: freshDescribe,
      relatedResources: freshRelated,
      usageHistory,
    };
  }

  async function safeText(promise: Promise<string>, fallback = "") {
    try {
      return await promise;
    } catch (error) {
      if (["FORBIDDEN", "UNAUTHORIZED", "KUBECTL_AUTH_DENIED"].includes(toErrorInfo(error).code)) throw error;
      return fallback;
    }
  }

  async function safeItems<T>(promise: Promise<{ items: T[] }>, fallback: T[]) {
    try {
      const response = await promise;
      return response.items || fallback;
    } catch (error) {
      if (["FORBIDDEN", "UNAUTHORIZED", "KUBECTL_AUTH_DENIED"].includes(toErrorInfo(error).code)) throw error;
      return fallback;
    }
  }

  async function analyze() {
    const startedFor = visit;
    const controller = new AbortController();
    collection.current = controller;
    const current = () => objectKeyRef.current === startedFor;
    onLoadingChange(true);
    onError(null);
    try {
      const request = await buildFreshRequest(controller.signal);
      if (controller.signal.aborted) return;
      collection.current = null;
      if (objectKeyRef.current !== startedFor) return;
      const result = await api.analyzeResourceWithLlm(request);
      if (current()) onAnswer(result);
    } catch (err) {
      if (!controller.signal.aborted && current()) onError(toErrorInfo(err));
    } finally {
      if (current()) onLoadingChange(false);
    }
  }

  async function togglePromptPreview() {
    if (promptPreviewOpen) {
      setPromptPreviewOpen(false);
      return;
    }
    const startedFor = visit;
    const controller = new AbortController();
    collection.current = controller;
    setPromptPreviewLoading(true);
    onError(null);
    try {
      const request = await buildFreshRequest(controller.signal);
      if (controller.signal.aborted) return;
      collection.current = null;
      if (objectKeyRef.current !== startedFor) return;
      const result = await api.previewLlmResourcePrompt(request);
      if (objectKeyRef.current !== startedFor) return;
      const text = result.messages.map((message) => `ROLE: ${message.role}\n${message.content}`).join("\n\n---\n\n");
      setPromptPreview(text);
      setPromptPreviewOpen(true);
    } catch (err) {
      if (!controller.signal.aborted && objectKeyRef.current === startedFor) onError(toErrorInfo(err));
    } finally {
      if (objectKeyRef.current === startedFor) setPromptPreviewLoading(false);
    }
  }

  if (!configured) {
    return (
      <section className="llm-tab empty-state">
        <strong>{t("llm.notConfigured")}</strong>
        <p>{t("llm.configureInSettings")}</p>
      </section>
    );
  }

  return (
    <section className="llm-tab">
      <header className="llm-tab-header">
        <div>
          <h3>{t("llm.diagnostics")}</h3>
          <p>{llm?.model}</p>
        </div>
        <div className="llm-tab-actions">
          <button className="primary" onClick={() => void analyze()} disabled={busy}>
            {loading ? t("llm.analyzing") : answer ? t("llm.rerun") : t("llm.analyze")}
          </button>
          {/* Disabled only while this button is itself fetching a preview.
              Hiding an open prompt is local - it never waits on anything - and
              tying it to the analysis left the prompt stuck on screen for as
              long as the model took to answer. Opening it during an analysis is
              a separate read and worth allowing: it is when you most want to
              see what was sent. */}
          <button onClick={() => void togglePromptPreview()} disabled={promptPreviewLoading}>
            {promptPreviewLoading ? t("llm.collectingContext") : promptPreviewOpen ? t("llm.hidePrompt") : t("llm.showPrompt")}
          </button>
          {answer ? <button onClick={() => onCopy(answer, t("llm.answerCopied"))}>{t("llm.copyAnswer")}</button> : null}
          {promptPreviewOpen ? <button onClick={() => onCopy(promptPreview, t("llm.promptCopied"))}>{t("llm.copyPrompt")}</button> : null}
        </div>
      </header>
      <ErrorPanel error={error} copyLabel={copyLabel} title={t("llm.analysisFailed")} t={t} />

      {promptPreviewOpen ? (
        <section className="llm-prompt-preview">
          <div className="llm-meta">
            <span>{t("llm.promptPreview")}</span>
          </div>
          <pre className="llm-answer">{promptPreview}</pre>
        </section>
      ) : null}

      {answer ? (
        <>
          <div className="llm-meta">
            <span>
              {t("llm.model")}: {model}
            </span>
            <span>
              {t("llm.elapsed")}: {elapsedMs} ms
            </span>
            <span>
              {t("llm.contextSize")}: {contextChars}
            </span>
            <span>
              {t("llm.truncated")}: {truncated ? t("llm.yes") : t("llm.no")}
            </span>
          </div>
          <pre className="llm-answer">{answer || t("llm.noResponse")}</pre>
        </>
      ) : loading ? (
        <div className="muted">{t("llm.analyzing")}</div>
      ) : (
        <div className="muted">{t("llm.noResponse")}</div>
      )}
    </section>
  );
}
