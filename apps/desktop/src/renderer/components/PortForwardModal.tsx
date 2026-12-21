import { useState } from "react";
import { ArrowRightLeft, X } from "lucide-react";
import type { ErrorInfo, PortForwardStartRequest, ResourceRow } from "../types";
import { forwardableServicePorts } from "../utils/serviceAddresses";
import { ErrorPanel } from "./ErrorPanel";

interface PortForwardModalProps {
  clusterId: string;
  clusterName: string;
  draft: PortForwardStartRequest;
  row: ResourceRow;
  error: ErrorInfo | null;
  copyLabel: string;
  loading: boolean;
  onDraftChange: (draft: PortForwardStartRequest) => void;
  onCancel: () => void;
  onStart: () => void;
  t?: (key: string) => string;
}

const ENGLISH: Record<string, string> = {
  "portForward.title": "Port forward",
  "portForward.close": "Close",
  "portForward.expose": "Expose {target} on localhost.",
  "portForward.detectedPorts": "Detected ports",
  "portForward.noPorts": "No ports were detected for this resource. Enter the remote container port explicitly.",
  "portForward.remotePort": "Remote port",
  "portForward.remotePlaceholder": "remote port",
  "portForward.localPort": "Local port",
  "portForward.auto": "auto",
  "portForward.autoPick": "Auto-pick free local port",
  "portForward.autoNote": "KubeDeck will replace auto with a free high local port after Start.",
  "portForward.busyNote": "If the requested local port is busy, KubeDeck will fail clearly instead of stealing another process port.",
  "portForward.cancel": "Cancel",
  "portForward.start": "Start",
  "portForward.starting": "Starting...",
};

export function PortForwardModal({ clusterId, clusterName, draft, row, error, copyLabel, loading, onDraftChange, onCancel, onStart, t }: PortForwardModalProps) {
  // Empty manual input must not silently opt into an automatic port.
  const [automatic, setAutomatic] = useState(draft.localPort === 0);
  const portChoices = portChoicesForRow(row, draft.resource, draft.remotePort);
  // Without a translator the window speaks English, as it always did.
  const say = (key: string) => {
    const translated = t?.(key);
    return translated && translated !== key ? translated : (ENGLISH[key] ?? key);
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section className="confirm-modal port-forward-modal" role="dialog" aria-modal="true" aria-labelledby="port-forward-title">
        <header>
          <h2 id="port-forward-title">{say("portForward.title")}</h2>
          <button className="icon-button" disabled={loading} onClick={onCancel} title={say("portForward.close")}>
            <X size={16} />
          </button>
        </header>
        <div className="confirm-body">
          <p>{say("portForward.expose").replace("{target}", `${draft.resource}/${draft.name}`)}</p>
          <div className="bulk-delete-meta">
            <span>{clusterName && clusterName !== clusterId ? clusterName + " (" + clusterId + ")" : clusterId}</span>
            <span>{draft.namespace}</span>
          </div>
          <ErrorPanel error={error} copyLabel={copyLabel} t={t} />
          {portChoices.length ? (
            <div className="port-forward-port-pills" aria-label={say("portForward.detectedPorts")}>
              {portChoices.map((port) => (
                <button key={port} disabled={loading} type="button" className={draft.remotePort === port ? "active" : ""} onClick={() => onDraftChange({ ...draft, remotePort: port })}>
                  {port}
                </button>
              ))}
            </div>
          ) : (
            <p className="muted">{say("portForward.noPorts")}</p>
          )}
          <div className="port-forward-grid">
            <label className="confirm-field">
              {say("portForward.remotePort")}
              <input
                type="number"
                min="1"
                max="65535"
                disabled={loading}
                value={draft.remotePort === 0 ? "" : draft.remotePort}
                placeholder={say("portForward.remotePlaceholder")}
                onChange={(event) => onDraftChange({ ...draft, remotePort: event.target.value ? Number(event.target.value) : 0 })}
              />
            </label>
            <label className="confirm-field">
              {say("portForward.localPort")}
              <input
                type="number"
                min="1"
                max="65535"
                value={draft.localPort === 0 ? "" : draft.localPort}
                placeholder={automatic ? say("portForward.auto") : "1–65535"}
                disabled={loading || automatic}
                onChange={(event) => onDraftChange({ ...draft, localPort: Number(event.target.value) })}
              />
            </label>
          </div>
          <label className="inline-check">
            <input
              disabled={loading}
              type="checkbox"
              checked={automatic}
              onChange={(event) => {
                setAutomatic(event.target.checked);
                onDraftChange({ ...draft, localPort: event.target.checked ? 0 : suggestedLocalPort(draft.remotePort) });
              }}
            />
            {say("portForward.autoPick")}
          </label>
          <code>
            kubectl port-forward -n {draft.namespace} {draft.resource}/{draft.name} {automatic ? "auto" : validPort(draft.localPort) ? draft.localPort : "local-port"}:
            {portForwardRemotePreview(draft.remotePort)}
          </code>
          {automatic ? <p className="muted">{say("portForward.autoNote")}</p> : null}
          <p className="muted">{say("portForward.busyNote")}</p>
        </div>
        <footer>
          <button onClick={onCancel} disabled={loading}>
            {say("portForward.cancel")}
          </button>
          <button className="primary" onClick={onStart} disabled={loading || (automatic ? draft.localPort !== 0 : !validPort(draft.localPort)) || !validPort(draft.remotePort)}>
            {loading ? say("portForward.starting") : say("portForward.start")}
          </button>
        </footer>
      </section>
    </div>
  );
}

// One picture for port forwarding wherever it is offered: two opposite arrows,
// a tunnel from this machine to the cluster and back. It used to be the
// Network icon, which is also the Related tab's, and the button read as a
// second way to the same tab.
export const PortForwardIcon = ArrowRightLeft;

export function supportsPortForward(resource: string, row: ResourceRow) {
  // An ExternalName has nothing behind it to forward to, and kubectl forwards
  // TCP only, so a Service of UDP ports alone has nothing to offer either.
  if (resource === "services" && (String(row.type ?? "") === "ExternalName" || (Array.isArray(row.servicePortItems) && forwardableServicePorts(row).length === 0))) return false;
  return ["pods", "services", "deployments"].includes(resource) && Boolean(row.namespace);
}

export function defaultPortForwardDraft(resource: string, row: ResourceRow, remotePort = portChoicesForRow(row, resource)[0] || 0): PortForwardStartRequest {
  return {
    uid: row.uid,
    namespace: String(row.namespace || "default"),
    resource: resource.slice(0, -1),
    name: row.name,
    localPort: 0,
    remotePort,
  };
}

// A Service is forwarded through `svc/`, where kubectl takes one of the
// Service's own ports and refuses its targetPorts and nodePorts, so those are
// the only ones offered, in the order the Service declares them.
export function portChoicesForRow(row: ResourceRow, resource: string, selectedPort?: number) {
  if (resource.startsWith("service")) {
    const ports = forwardableServicePorts(row).map((port) => port.port);
    if (ports.length) return ports.slice(0, 12);
  }
  const candidates = new Set<number>();
  addPortCandidates(candidates, row.ports);
  addPortCandidates(candidates, row.port);
  addPortCandidates(candidates, row.targetPort);
  addPortCandidates(candidates, row.containerPorts);
  addPortCandidates(candidates, row.servicePorts);
  if (selectedPort && validPort(selectedPort)) candidates.add(selectedPort);
  return Array.from(candidates)
    .filter(validPort)
    .sort((left, right) => left - right)
    .slice(0, 12);
}

function addPortCandidates(target: Set<number>, value: unknown) {
  if (value === null || value === undefined || value === "") return;
  if (typeof value === "number") {
    if (validPort(value)) target.add(value);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => addPortCandidates(target, item));
    return;
  }
  if (typeof value === "object") {
    Object.values(value as Record<string, unknown>).forEach((item) => addPortCandidates(target, item));
    return;
  }
  for (const match of String(value).matchAll(/\b(\d{1,5})\b/g)) {
    const port = Number(match[1]);
    if (validPort(port)) target.add(port);
  }
}

function suggestedLocalPort(_remotePort: number) {
  return randomPortForwardPort();
}

function randomPortForwardPort() {
  return 62000 + Math.floor(Math.random() * (65535 - 62000 + 1));
}

function validPort(port: number) {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function portForwardRemotePreview(port: number) {
  return validPort(port) ? String(port) : "remote-port";
}
