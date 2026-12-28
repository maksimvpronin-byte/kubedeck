import type { Dispatch, SetStateAction } from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { parseDocument } from "yaml";
import type { YamlActionsApi } from "../api/contracts";
import type { ErrorInfo, ResourceRow } from "../types";
import { toErrorInfo } from "../utils/errors";
import { ManifestIdentityError, verifyManifestUid } from "../utils/manifestIdentity";

interface Options {
  api: YamlActionsApi;
  clusterId: string;
  pod: ResourceRow | null;
  resource: string;
  currentObjectKey: string;
  t: (key: string) => string;
  yamlDraft: string;
  yamlBaseline: string;
  setYamlBaseline: Dispatch<SetStateAction<string>>;
  setYamlDraft: Dispatch<SetStateAction<string>>;
  setYamlObjectKey: Dispatch<SetStateAction<string>>;
  setLoading: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<ErrorInfo | null>>;
  setApplyResult: Dispatch<SetStateAction<string>>;
  setYamlStatus: Dispatch<SetStateAction<string>>;
  setYamlApplyConfirmOpen: Dispatch<SetStateAction<boolean>>;
  onActionComplete: () => void;
}

export function usePodDrawerYamlActions({
  api,
  clusterId,
  pod,
  resource,
  currentObjectKey,
  t,
  yamlDraft,
  yamlBaseline,
  setYamlBaseline,
  setYamlDraft,
  setYamlObjectKey,
  setLoading,
  setError,
  setApplyResult,
  setYamlStatus,
  setYamlApplyConfirmOpen,
  onActionComplete,
}: Options) {
  const pending = useRef<AbortController | null>(null);
  const [readOnlyReason, setReadOnlyReason] = useState<"yaml.replaced" | "yaml.reloadAfterApply" | "yaml.secretAccessDenied" | null>(null);
  const draft = useRef(yamlDraft);
  useLayoutEffect(() => {
    draft.current = yamlDraft;
  }, [yamlDraft]);
  useLayoutEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [currentObjectKey],
  );

  useLayoutEffect(() => setReadOnlyReason(null), [currentObjectKey]);

  function verifyReload(text: string, afterApply: boolean) {
    const document = verifyManifestUid(pod?.uid, text);
    if (!afterApply || !document) return;
    const version = document.getIn(["metadata", "resourceVersion"]);
    if (typeof version !== "string" || !version.trim()) throw new Error(t("yaml.missingVersion"));
  }

  function handleReadFailure(err: unknown, afterApply: boolean) {
    const info = toErrorInfo(err);
    if ((resource === "secrets" || resource === "secret") && (info.code === "UNAUTHORIZED" || info.code === "FORBIDDEN")) {
      setYamlDraft("");
      setYamlBaseline("");
      setYamlApplyConfirmOpen(false);
      setReadOnlyReason("yaml.secretAccessDenied");
    } else if (err instanceof ManifestIdentityError) setReadOnlyReason("yaml.replaced");
    else if (afterApply) setReadOnlyReason("yaml.reloadAfterApply");
    setError(info);
  }

  function begin() {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    setLoading(true);
    setError(null);
    setApplyResult("");
    setYamlStatus("");
    return request;
  }

  function finish(request: AbortController) {
    if (pending.current !== request) return;
    pending.current = null;
    setLoading(false);
  }

  async function runYamlDryRun() {
    if (!pod || readOnlyReason) return;
    const request = begin();
    try {
      await api.dryRunYaml(clusterId, yamlDraft, request.signal);
      if (!request.signal.aborted && draft.current === yamlDraft) setYamlStatus(t("yaml.dryRunPassed"));
    } catch (err) {
      if (!request.signal.aborted && draft.current === yamlDraft) setError(toErrorInfo(err));
    } finally {
      finish(request);
    }
  }

  async function applyYaml(typedName: string) {
    if (!pod || readOnlyReason) return;
    const namespace = String(pod.namespace || "_cluster");
    const request = begin();
    try {
      verifyManifestUid(pod.uid, yamlBaseline);
      verifyManifestUid(pod.uid, yamlDraft);
      const original = parseDocument(yamlBaseline, { uniqueKeys: true });
      const version = original.getIn(["metadata", "resourceVersion"]);
      if (version !== parseDocument(yamlDraft).getIn(["metadata", "resourceVersion"])) throw new ManifestIdentityError();
      const kind = original.get("kind");
      const apiVersion = original.get("apiVersion");
      if (original.errors.length || typeof kind !== "string" || !kind || typeof apiVersion !== "string" || !apiVersion) throw new Error(t("yaml.missingIdentity"));
      // Leaving the drawer must not cancel an already submitted mutation.
      await api.applyYaml(clusterId, yamlDraft, namespace, pod.name, typedName, { kind, apiVersion, ...(pod.uid ? { uid: pod.uid } : {}) });
      if (request.signal.aborted) return;
      setYamlBaseline(yamlDraft);
      setYamlObjectKey(currentObjectKey);
      onActionComplete();
      try {
        const refreshed = await api.resourceText(clusterId, resource, namespace, pod.name, "yaml", request.signal);
        if (request.signal.aborted) return;
        verifyReload(refreshed, true);
        setYamlBaseline(refreshed);
        setYamlDraft((current) => (current === yamlDraft ? refreshed : current));
        if (draft.current === yamlDraft) setYamlStatus(t("yaml.applied"));
      } catch (err) {
        if (request.signal.aborted) return;
        // The write succeeded, but the submitted version predates it. Keep the
        // draft for copying and only allow another write after a verified read.
        handleReadFailure(err, true);
      }
    } catch (err) {
      if (!request.signal.aborted) {
        const info = toErrorInfo(err);
        if (info.code === "UID_MISMATCH") setReadOnlyReason("yaml.replaced");
        setError(info);
      }
    } finally {
      if (!request.signal.aborted) setYamlApplyConfirmOpen(false);
      finish(request);
    }
  }

  function resetYamlDraft() {
    setYamlDraft(yamlBaseline);
    setYamlStatus("");
    setApplyResult("");
    setError(null);
  }

  async function reloadYamlFromCluster() {
    if (!pod) return false;
    const request = begin();
    try {
      const text = await api.resourceText(clusterId, resource, String(pod.namespace || "_cluster"), pod.name, "yaml", request.signal);
      if (request.signal.aborted || draft.current !== yamlDraft) return false;
      verifyReload(text, readOnlyReason === "yaml.reloadAfterApply" || readOnlyReason === "yaml.secretAccessDenied");
      setReadOnlyReason(null);
      setYamlBaseline(text);
      setYamlDraft((current) => (current === yamlDraft ? text : current));
      setYamlObjectKey(currentObjectKey);
      return true;
    } catch (err) {
      if (!request.signal.aborted) handleReadFailure(err, false);
      return false;
    } finally {
      finish(request);
    }
  }

  return { readOnlyReason: readOnlyReason ? t(readOnlyReason) : "", runYamlDryRun, applyYaml, resetYamlDraft, reloadYamlFromCluster };
}
