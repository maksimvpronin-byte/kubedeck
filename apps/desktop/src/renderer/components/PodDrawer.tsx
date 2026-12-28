import { type RefCallback, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PodDrawerApi } from "../api/contracts";
import type { NodeActionKind } from "../hooks/useBulkResourceActions";
import { usePodDrawerLlm } from "../hooks/usePodDrawerLlm";
import { drawerResourceIdentity, usePodDrawerResourceLifecycle } from "../hooks/usePodDrawerResourceLifecycle";
import { usePodDrawerYamlActions } from "../hooks/usePodDrawerYamlActions";
import { useUiClock } from "../hooks/useUiClock";
import type { PortForwardSession, PortForwardStartRequest, ResourceRow, Settings } from "../types";
import { toErrorInfo } from "../utils/errors";
import { manualJobName } from "../utils/manualJobName";
import type { ResourceWorkspaceTab } from "../utils/workspaceTabs";
import { ConfirmDialog, type ConfirmRequest } from "./ConfirmDialog";
import { availableDrawerTabs, type DrawerTab, PodDrawerActions, PodDrawerHeader, PodDrawerTabs } from "./PodDrawerChrome";
import { actionLabel, currentReplicas, type ResourceAction, ResourceActionConfirmModal, supportedActions, TerminalContainerPickerModal, validReplicas, YamlApplyConfirmModal } from "./PodDrawerModals";
import { PodDrawerTabBody } from "./PodDrawerTabBody";
import { defaultPortForwardDraft, PortForwardModal, supportsPortForward } from "./PortForwardModal";
import { containerNames, eventTargetForOpen } from "./podDrawerHelpers";
import type { YamlEditorHandle } from "./YamlSourceEditor";

interface Props {
  api: PodDrawerApi;
  clusterId: string;
  clusterName: string;
  pod: ResourceRow | null;
  resource: string;
  canLogs: boolean;
  width: number;
  onResize: (width: number) => void;
  onActionComplete: () => void;
  onOpenRelated: (resource: string, namespace: string, name: string, uid?: string) => void;
  onDeleteRelatedPods: (rows: ResourceRow[]) => void;
  workspaceTabs: ResourceWorkspaceTab[];
  currentWorkspaceTabId: string;
  onPortForwardStarted?: (session: PortForwardSession) => void;
  onOpenTerminal: (pod: ResourceRow, containers: string[], container: string) => void;
  onOpenNodeSsh: (node: ResourceRow) => void;
  onNodeAction?: (action: NodeActionKind, rows: ResourceRow[]) => void;
  onClose: () => void;
  copyLabel: string;
  settings?: Settings;
  t: (key: string) => string;
  labels: {
    summary: string;
    yaml: string;
    describe: string;
    logs: string;
  };
  initialTab?: DrawerTab;
  onTabChange?: (tab: DrawerTab) => void;
  logDockRef: RefCallback<HTMLDivElement>;
  onDirtyChange?: (dirty: boolean) => void;
}

export function PodDrawer({
  api,
  clusterId,
  clusterName,
  pod,
  resource,
  canLogs,
  width,
  onResize,
  onActionComplete,
  onOpenRelated,
  onDeleteRelatedPods,
  workspaceTabs,
  currentWorkspaceTabId,
  onPortForwardStarted,
  onOpenTerminal,
  onOpenNodeSsh,
  onNodeAction,
  onClose,
  copyLabel,
  labels,
  settings,
  t,
  initialTab = "summary",
  onTabChange,
  logDockRef,
  onDirtyChange,
}: Props) {
  const [tab, setTab] = useState<DrawerTab>(initialTab);
  const [applyResult, setApplyResult] = useState("");
  const [yamlStatus, setYamlStatus] = useState("");

  const [pendingAction, setPendingAction] = useState<ResourceAction | null>(null);
  const confirmedGeneration = useRef<number | undefined>(undefined);
  const [triggerJobName, setTriggerJobName] = useState("");
  const [yamlApplyConfirmOpen, setYamlApplyConfirmOpen] = useState(false);
  const [portForwardDraft, setPortForwardDraft] = useState<PortForwardStartRequest | null>(null);
  const [replicas, setReplicas] = useState("1");
  const [relatedResourceFilter, setRelatedResourceFilter] = useState("all");
  const [terminalPickerOpen, setTerminalPickerOpen] = useState(false);
  const editorRef = useRef<YamlEditorHandle | null>(null);
  const onTabChangeRef = useRef(onTabChange);
  const onDirtyChangeRef = useRef(onDirtyChange);
  onTabChangeRef.current = onTabChange;
  onDirtyChangeRef.current = onDirtyChange;

  const currentObjectKey = drawerResourceIdentity(clusterId, resource, pod);
  const objectKeyRef = useRef({ currentObjectKey });
  if (objectKeyRef.current.currentObjectKey !== currentObjectKey) objectKeyRef.current = { currentObjectKey };
  useEffect(
    () => () => {
      objectKeyRef.current = { currentObjectKey: "" };
    },
    [],
  );
  const llm = usePodDrawerLlm(currentObjectKey);
  const lifecycle = usePodDrawerResourceLifecycle({ api, clusterId, pod, resource, tab, currentObjectKey });
  const { yamlBaseline, setYamlBaseline, yamlDraft, setYamlDraft, setYamlObjectKey, loading, setLoading, error, setError } = lifecycle;
  const [discardSecret, setDiscardSecret] = useState<ConfirmRequest | null>(null);
  const guardSecret = (proceed: () => void) => {
    if (!secretDirty) proceed();
    else setDiscardSecret({ danger: true, title: t("common.unsavedTitle"), message: t("secret.discardDraft"), confirmLabel: t("common.discardChanges"), onConfirm: proceed });
  };
  const [secretDirty, setSecretDirty] = useState(false);
  const yamlChanged = yamlDraft !== yamlBaseline;
  // Only the summary shows an age, and the drawer carries a terminal and a
  // YAML editor: ticking a clock the other tabs never read re-rendered all of
  // them once a second.
  const now = useUiClock(Boolean(pod) && tab === "summary", 1000);
  const isNodeResource = resource === "nodes" || resource === "node";
  const yamlActions = usePodDrawerYamlActions({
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
  });
  const { applyYaml } = yamlActions;

  // A remembered tab carries over between objects of the same resource, so it
  // has to be dropped when this resource does not offer it.
  const drawerTabs = availableDrawerTabs(resource, canLogs);
  const resolvedInitialTab: DrawerTab = drawerTabs.includes(initialTab) ? initialTab : "summary";

  useEffect(() => onTabChangeRef.current?.(tab), [tab]);
  useEffect(() => setTab(resolvedInitialTab), [currentObjectKey, resolvedInitialTab]);
  // A pending return from a detached window must also notice edits to an
  // already dirty draft, including changes made by the editor's undo command.
  const reportSecretDirty = useCallback((dirty: boolean) => {
    setSecretDirty(dirty);
    if (dirty) onDirtyChangeRef.current?.(true);
  }, []);
  useLayoutEffect(() => {
    void yamlDraft;
    onDirtyChangeRef.current?.(yamlChanged || secretDirty);
    return () => onDirtyChangeRef.current?.(false);
  }, [yamlChanged, yamlDraft, secretDirty]);

  useEffect(() => {
    if (!canLogs && tab === "logs") setTab("summary");
  }, [canLogs, tab]);

  useEffect(() => {
    if (tab === "events" || (resource === "events" && tab === "related")) setTab("summary");
  }, [resource, tab]);

  useEffect(() => {
    setPortForwardDraft(null);
    setPendingAction(null);
    setDiscardSecret(null);
    setYamlApplyConfirmOpen(false);
    setApplyResult("");
    setYamlStatus("");
    setTerminalPickerOpen(false);

    setRelatedResourceFilter("all");
  }, [currentObjectKey]);

  useEffect(() => {
    if (!currentObjectKey || (tab !== "yaml" && tab !== "describe")) return;
    setApplyResult("");
    if (tab !== "yaml") setYamlStatus("");
  }, [tab, currentObjectKey]);

  async function runAction(action: ResourceAction) {
    if (!pod || (action === "scale" && !validReplicas(replicas))) return;
    const label = actionLabel(action, resource, t);
    // The drawer is reused when another row is selected. An answer that comes
    // back after that belongs to the object it was asked about: the list is
    // still refreshed, but this drawer's result, error, loading state - and
    // closing it - are left to the object now on screen.
    const actionObjectKey = objectKeyRef.current;
    const stillShown = () => objectKeyRef.current === actionObjectKey;

    // Close the confirmation dialog immediately. Kubernetes delete/restart operations can
    // wait for graceful termination or controller reconciliation, so keeping the modal
    // open makes the UI look frozen even though the action was accepted.
    setPendingAction(null);
    setLoading(true);
    setError(null);
    setApplyResult(`${label}: ${t("drawer.action.requested")}…`);
    try {
      const result = await api.resourceAction(clusterId, resource, String(pod.namespace || "_cluster"), pod.name, action, {
        uid: pod.uid,
        generation: confirmedGeneration.current,
        ...(action === "scale" ? { replicas: Number(replicas) } : {}),
        ...(action === "trigger" ? { jobName: triggerJobName } : {}),
        typedName: action === "delete" ? "" : pod.name,
      });
      onActionComplete();
      if (!stillShown()) return;
      setApplyResult(result || `${label}: ${t("drawer.action.requested")}`);
      if (action === "delete" || (resource === "pods" && action === "restart")) onClose();
    } catch (err) {
      if (!stillShown()) return;
      setApplyResult(`${label}: ${t("drawer.action.failed")}`);
      setError(toErrorInfo(err));
    } finally {
      if (stillShown()) setLoading(false);
    }
  }

  async function startPortForward() {
    if (!portForwardDraft) return;
    const owner = objectKeyRef.current;
    setLoading(true);
    setError(null);
    setApplyResult("");
    try {
      const session = await api.startPortForward(clusterId, portForwardDraft);
      if (objectKeyRef.current !== owner) return;
      setApplyResult(`Port forward started: ${session.url} -> ${portForwardDraft.resource}/${portForwardDraft.name}:${portForwardDraft.remotePort}`);
      onPortForwardStarted?.(session);
      window.setTimeout(() => {
        if (objectKeyRef.current !== owner) return;
        setApplyResult((current) => (current.startsWith("Port forward started:") ? "" : current));
      }, 5000);
      setPortForwardDraft(null);
    } catch (err) {
      if (objectKeyRef.current === owner) setError(toErrorInfo(err));
    } finally {
      if (objectKeyRef.current === owner) setLoading(false);
    }
  }

  // From the header with the first port, or from a Service's port with that one.
  function openPortForward(remotePort?: number) {
    if (!pod) return;
    setError(null);
    setApplyResult("");
    setPortForwardDraft(defaultPortForwardDraft(resource, pod, remotePort));
  }

  function closePortForwardDraft() {
    setPortForwardDraft(null);
    setApplyResult((current) => (current.startsWith("Port forward started:") ? "" : current));
  }

  async function copyText(text: string, message = "Copied") {
    try {
      if (!navigator.clipboard) return;
      await navigator.clipboard.writeText(text);
      setApplyResult(message);
      window.setTimeout(() => {
        setApplyResult((current) => (current === message ? "" : current));
      }, 2500);
    } catch {
      // Clipboard permission errors must not report a successful copy.
    }
  }

  function openTerminal(containerName?: string) {
    if (!pod) return;
    const containers = containerNames(pod);
    if (!containerName && containers.length > 1) {
      setTerminalPickerOpen(true);
      return;
    }
    onOpenTerminal(pod, containers, containerName ?? containers[0] ?? "");
    setTerminalPickerOpen(false);
  }

  if (!pod) return null;

  const isCrdDefinitionResource = resource === "customresourcedefinitions" || resource === "customresourcedefinitions.apiextensions.k8s.io";
  const isCrdInstanceResource = !isCrdDefinitionResource && (Boolean(pod.crdInstance) || resource.includes("."));
  const actions = isCrdDefinitionResource ? [] : isCrdInstanceResource ? ["delete" as ResourceAction] : supportedActions(resource);
  const namespaceText = String(pod.namespace || "_cluster");
  const involvedTarget = resource === "events" ? eventTargetForOpen(pod) : null;
  const yamlReadOnly = isCrdDefinitionResource;
  return (
    <aside className="drawer" style={{ width }}>
      <div
        className="drawer-resize-handle"
        onMouseDown={(event) => {
          event.preventDefault();
          const startX = event.clientX;
          const startWidth = width;
          const onMove = (moveEvent: MouseEvent) => {
            onResize(Math.min(920, Math.max(360, startWidth + startX - moveEvent.clientX)));
          };
          const onUp = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
          };
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
        }}
      />
      <PodDrawerHeader
        resource={resource}
        namespace={namespaceText}
        name={pod.name}
        onCopyName={() => void copyText(pod.name, t("drawer.nameCopied"))}
        t={t}
        onClose={onClose}
        actions={
          <PodDrawerActions
            actions={actions}
            resource={resource}
            row={pod}
            loading={loading}
            applyResult={applyResult}
            involvedTarget={involvedTarget}
            onAction={(action) => {
              // Fixed at the press, not at each render of the confirmation, so
              // the name in the preview is the name the Job is created under.
              if (action === "trigger") setTriggerJobName(manualJobName(pod.name, Date.now()));
              if (action === "scale") setReplicas(String(currentReplicas(pod)));
              confirmedGeneration.current = typeof pod.generation === "number" && pod.generation > 0 && ["trigger", "scale", "redeploy", "restart"].includes(action) ? pod.generation : undefined;
              setPendingAction(action);
            }}
            onTerminal={() => (isNodeResource ? onOpenNodeSsh(pod) : openTerminal())}
            onNodeAction={onNodeAction}
            canPortForward={supportsPortForward(resource, pod)}
            onPortForward={() => openPortForward()}
            onOpenRelated={(resource, ns, name) => onOpenRelated(resource, ns, name, typeof pod.involvedUid === "string" ? pod.involvedUid : undefined)}
            t={t}
          />
        }
      />
      <PodDrawerTabs
        tabs={drawerTabs}
        active={tab}
        labels={labels}
        llmLabel={t("llm.title")}
        onChange={(next) => {
          if (next !== tab) guardSecret(() => setTab(next));
        }}
        t={t}
      />
      <PodDrawerTabBody
        tab={tab}
        api={api}
        clusterId={clusterId}
        pod={pod}
        resource={resource}
        settings={settings}
        copyLabel={copyLabel}
        t={t}
        now={now}
        lifecycle={lifecycle}
        logDockRef={logDockRef}
        yamlActions={yamlActions}
        llm={llm}
        isCrdDefinitionResource={isCrdDefinitionResource}
        isCrdInstanceResource={isCrdInstanceResource}
        onSecretDirty={reportSecretDirty}
        yamlChanged={yamlChanged}
        yamlReadOnly={yamlReadOnly}
        yamlStatus={yamlStatus}
        namespaceText={namespaceText}
        editorRef={editorRef}
        workspaceTabs={workspaceTabs}
        currentWorkspaceTabId={currentWorkspaceTabId}
        relatedResourceFilter={relatedResourceFilter}
        onRelatedResourceFilterChange={setRelatedResourceFilter}
        onOpenRelated={onOpenRelated}
        onDeleteRelatedPods={onDeleteRelatedPods}
        onYamlStatusChange={setYamlStatus}
        onRequestYamlApply={() => {
          if (!yamlReadOnly) setYamlApplyConfirmOpen(true);
        }}
        onCopy={copyText}
        onPortForward={pod && supportsPortForward(resource, pod) ? openPortForward : undefined}
      />
      {pendingAction && pod ? (
        <ResourceActionConfirmModal
          t={t}
          action={pendingAction}
          clusterId={clusterId}
          clusterName={clusterName}
          resource={resource}
          row={pod}
          replicas={replicas}
          onReplicasChange={setReplicas}
          jobName={triggerJobName}
          loading={loading}
          onCancel={() => setPendingAction(null)}
          onConfirm={() => void runAction(pendingAction)}
        />
      ) : null}
      {portForwardDraft ? (
        <PortForwardModal
          clusterId={clusterId}
          clusterName={clusterName}
          draft={portForwardDraft}
          row={pod}
          error={error}
          copyLabel={copyLabel}
          loading={loading}
          onDraftChange={setPortForwardDraft}
          onCancel={closePortForwardDraft}
          onStart={startPortForward}
          t={t}
        />
      ) : null}
      {yamlApplyConfirmOpen && pod ? (
        <YamlApplyConfirmModal
          clusterId={clusterId}
          clusterName={clusterName}
          t={t}
          resource={resource}
          row={pod}
          loading={loading}
          onCancel={() => setYamlApplyConfirmOpen(false)}
          onApply={() => void applyYaml(pod.name)}
        />
      ) : null}
      <ConfirmDialog t={t} request={discardSecret} onClose={() => setDiscardSecret(null)} />

      {terminalPickerOpen && pod ? (
        <TerminalContainerPickerModal t={t} row={pod} containers={containerNames(pod)} onCancel={() => setTerminalPickerOpen(false)} onOpenContainer={openTerminal} />
      ) : null}
    </aside>
  );
}
