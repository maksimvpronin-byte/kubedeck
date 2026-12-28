import { verifyManifestUid } from "../utils/manifestIdentity";
import { useEffect, useRef, useState } from "react";
import type { PortForwardsApi } from "../api/contracts";
import type { Cluster, ErrorInfo, PortForwardSession } from "../types";
import { asErrorInfo } from "../utils/errors";
import { ErrorPanel } from "./ErrorPanel";
import { useAsyncActionFeedback } from "../hooks/useAsyncActionFeedback";
import { AsyncActionButton, refreshActionLabels } from "./AsyncActionButton";

export function PortForwardsPanel({
  api,
  cluster,
  clusters,
  copyLabel,
  t,
}: {
  clusters?: Cluster[];
  api: PortForwardsApi | null;
  cluster: Cluster | null;
  copyLabel: string;
  t: (key: string) => string;
}) {
  const [sessions, setSessions] = useState<PortForwardSession[]>([]);
  const [loading, setLoading] = useState(false);
  const [localError, setLocalError] = useState<ErrorInfo | null>(null);
  const [message, setMessage] = useState("");
  const refreshFeedback = useAsyncActionFeedback();
  const latest = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const mutating = useRef(false);
  function cancelRead() {
    latest.current++;
    pending.current?.abort();
    pending.current = null;
  }

  async function refresh(options: { quiet?: boolean } = {}) {
    if (!api) return false;
    cancelRead();
    const id = latest.current;
    const controller = new AbortController();
    pending.current = controller;
    if (!options.quiet) setLoading(true);
    try {
      const { items } = await api.portForwards(controller.signal);
      if (id !== latest.current) return false;
      setSessions(items);
      setLocalError(null);
      return true;
    } catch (err) {
      if (id !== latest.current) return false;
      const info = asErrorInfo(err);
      setLocalError(info);
      return false;
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!options.quiet) setLoading(false);
    }
  }

  async function stop(id: string) {
    if (!api) return;
    cancelRead();
    mutating.current = true;
    setMessage("");
    setLoading(true);
    try {
      await api.stopPortForward(id);
      setSessions((current) => current.filter((item) => item.id !== id));
      await refresh({ quiet: true });
      setMessage(t("portForwards.stopped"));
    } catch (err) {
      const info = asErrorInfo(err);
      setLocalError(info);
    } finally {
      mutating.current = false;
      setLoading(false);
    }
  }

  async function restart(session: PortForwardSession) {
    if (!api || !session.stoppable) return;
    cancelRead();
    mutating.current = true;
    setMessage("");
    setLoading(true);
    try {
      if (session.uid) {
        const text = await api.resourceText(session.clusterId, session.resource + "s", session.namespace, session.name, "yaml");
        verifyManifestUid(session.uid, text);
      }
      await api.stopPortForward(session.id);
      setSessions((current) => current.filter((item) => item.id !== session.id));
      const next = await api.startPortForward(session.clusterId, {
        uid: session.uid,
        namespace: session.namespace,
        resource: session.resource,
        name: session.name,
        localPort: session.localPort,
        remotePort: session.remotePort,
      });
      setMessage(`${t("portForwards.restarted")}: ${next.url}`);
      await refresh({ quiet: true });
    } catch (err) {
      await refresh({ quiet: true });
      const info = asErrorInfo(err);
      setLocalError(info);
    } finally {
      mutating.current = false;
      setLoading(false);
    }
  }

  // "Copied" only once the clipboard has taken it.
  async function copyUrl(session: PortForwardSession) {
    let copied = false;
    try {
      await navigator.clipboard.writeText(session.url);
      copied = true;
    } catch {
      copied = false;
    }
    const text = `${t(copied ? "portForwards.copied" : "portForwards.copyFailed")}: ${session.url}`;
    setMessage(text);
    window.setTimeout(() => {
      setMessage((current) => (current === text ? "" : current));
    }, 2500);
  }

  useEffect(() => {
    void refresh({ quiet: true });
    return cancelRead;
  }, [api, cluster?.id]);

  useEffect(() => {
    if (!api) return;
    const interval = window.setInterval(() => {
      if (!pending.current && !mutating.current) void refresh({ quiet: true });
    }, 5000);
    return () => window.clearInterval(interval);
  }, [api, cluster?.id]);

  const groups = new Map<string, PortForwardSession[]>();
  for (const session of sessions) {
    const id = session.clusterId || "";
    const group = groups.get(id) ?? [];
    group.push(session);
    groups.set(id, group);
  }
  const clusterLabel = (id: string) => {
    const name = clusters?.find((c) => c.id === id)?.displayName ?? (id === cluster?.id ? cluster.displayName : undefined);
    return name && name !== id ? name + " (" + id + ")" : id || t("portForwards.unknownCluster");
  };
  return (
    <section className="port-forward-panel">
      <header>
        <div>
          <h2>{t("portForwards.title")}</h2>
          <p className="muted">
            {t("portForwards.activeSessions")}: {sessions.length}
          </p>
        </div>
        <AsyncActionButton className="icon-text" phase={refreshFeedback.phase} labels={refreshActionLabels(t)} onClick={() => void refreshFeedback.run(() => refresh())} disabled={loading} />
      </header>
      <ErrorPanel error={localError} copyLabel={copyLabel} t={t} />
      {message ? <p className="muted port-forward-message">{message}</p> : null}
      <div className="port-forward-list">
        {sessions.length === 0 ? <p className="muted">{t("portForwards.empty")}</p> : null}
        {Array.from(groups, ([id, group]) => (
          <section key={id} className="port-forward-group" aria-label={clusterLabel(id)}>
            <h3>{clusterLabel(id)}</h3>
            {group.map((session) => (
              <article className="port-forward-card" key={session.id} aria-label={clusterLabel(id) + " · " + session.namespace + "/" + session.name}>
                <div>
                  <strong>
                    {session.resource}/{session.name} <small>{session.source === "external" ? t("portForwards.external") : "KubeDeck"}</small>
                  </strong>
                  <span>
                    {session.namespace} · localhost:{session.localPort} → {session.resource}/{session.name}:{session.remotePort} · {session.status} · pid {session.pid}
                  </span>
                  <a href={session.url} target="_blank" rel="noreferrer">
                    {session.url}
                  </a>
                  {session.commandPreview ? <code>{session.commandPreview}</code> : null}
                </div>
                <div className="port-forward-actions">
                  <button onClick={() => void copyUrl(session)} disabled={loading}>
                    {t("portForwards.copyUrl")}
                  </button>
                  {session.stoppable ? (
                    <>
                      <button onClick={() => void restart(session)} disabled={loading}>
                        {t("portForwards.restart")}
                      </button>
                      <button onClick={() => void stop(session.id)} disabled={loading}>
                        {t("portForwards.stop")}
                      </button>
                    </>
                  ) : (
                    <button disabled title={t("portForwards.externalReadOnly")}>
                      {t("portForwards.external")}
                    </button>
                  )}
                </div>
              </article>
            ))}
          </section>
        ))}
      </div>
    </section>
  );
}
