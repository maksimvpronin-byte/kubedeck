import type { LucideIcon } from "lucide-react";
import { Activity, History, KeyRound, Server, SlidersHorizontal, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type LogLimits, logLimitOptions, normalizeLogLimits } from "../../shared/logLimits";
import type { KnownHostsApi, SettingsPanelApi } from "../api/contracts";
import type { ApiKeyUpdate, Cluster, ErrorInfo, KnownSshHost, Settings, SshAuthMethod } from "../types";
import { loadUiState, readUiState, saveUiState } from "../uiState";
import { toErrorInfo } from "../utils/errors";
import { normalizeRefreshIntervalSeconds, REFRESH_INTERVAL_OPTIONS_SECONDS } from "../utils/refresh";
import { normalizeSettingsSsh, normalizeSshPort, normalizeSshSettings } from "../utils/sshDefaults";
import { applyThemePreference, THEME_OPTIONS } from "../utils/theme";
import { AuditPanel } from "./AuditPanel";
import { ClusterPanel } from "./ClusterPanel";
import { KubeconfigEditorModal } from "./KubeconfigEditorModal";
import { ResourceCacheDiagnostics } from "./ResourceCacheDiagnostics";
import { WatchDiagnostics } from "./WatchDiagnostics";

type SettingsSection = "general" | "clusters" | "ssh" | "llm" | "diagnostics" | "activity";

const SETTINGS_SECTIONS: Array<{ id: SettingsSection; icon: LucideIcon }> = [
  { id: "general", icon: SlidersHorizontal },
  { id: "clusters", icon: Server },
  { id: "ssh", icon: KeyRound },
  { id: "llm", icon: Sparkles },
  { id: "diagnostics", icon: Activity },
  { id: "activity", icon: History },
];

function normalizeSettingsSection(value: unknown): SettingsSection {
  return SETTINGS_SECTIONS.some((item) => item.id === value) ? (value as SettingsSection) : "general";
}

export function SettingsPanel({
  api,
  settings,
  save,
  onLanguagePreview,
  onDirtyChange,
  t,
  clusters,
  activeCluster,
  selectedNamespaces,
  resourceTab,
  openingClusterId,
  importKubeconfig,
  openCluster,
  onKubeconfigSaved,
  saveClusterIdentity,
  connectedClusterIds,
  removeCluster,
  reorderClusters,
  reorderingClusters,
  onError,
}: {
  api: SettingsPanelApi | null;
  settings: Settings;
  save: (settings: Settings, apiKeyUpdate?: ApiKeyUpdate) => void | Promise<void>;
  onLanguagePreview: (language: Settings["language"] | null) => void;
  onDirtyChange?: (dirty: boolean) => void;
  t: (key: string) => string;
  clusters: Cluster[];
  activeCluster: Cluster | null;
  selectedNamespaces: string[];
  resourceTab: string;
  openingClusterId: string | null;
  importKubeconfig: () => void;
  openCluster: (cluster: Cluster) => void;
  // The editor's save; what follows it is the cluster controller's to decide.
  onKubeconfigSaved: (cluster: Cluster, cleanupFailed?: boolean) => void;
  saveClusterIdentity: (cluster: Cluster, name: string, label: string) => Promise<boolean>;
  connectedClusterIds?: string[];
  removeCluster: (cluster: Cluster) => void;
  reorderClusters: (clusters: Cluster[]) => void | Promise<void>;
  reorderingClusters: boolean;
  onError: (error: ErrorInfo | null) => void;
}) {
  const [draft, setDraft] = useState<Settings>(() => normalizeSettings(settings));
  // The config is fetched again after importing, renaming or opening a cluster
  // - all of which can be done from this panel - and every fetch is a new
  // settings object. Resetting the form on the object threw away whatever was
  // being edited; it is reset when what is saved actually changes.
  const savedSettingsKey = useMemo(() => comparableSettings(settings), [settings]);
  const savedSettingsRef = useRef(settings);
  savedSettingsRef.current = settings;
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState("");
  const [llmTestStatus, setLlmTestStatus] = useState<"idle" | "testing" | "success" | "error">("idle");
  const [llmTestMessage, setLlmTestMessage] = useState("");
  // One section at a time instead of one page three screens long; the last one
  // opened is where Settings opens next time.
  const [section, setSection] = useState<SettingsSection>(() => normalizeSettingsSection(loadUiState().settingsSection));
  const chooseSection = (next: SettingsSection) => {
    setSection(next);
    const state = readUiState();
    if (state) saveUiState({ ...state, settingsSection: next });
  };
  const [kubeconfigCluster, setKubeconfigCluster] = useState<Cluster | null>(null);
  const [clusterEditorDirty, setClusterEditorDirty] = useState(false);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [secretStorageAvailable, setSecretStorageAvailable] = useState<boolean | null>(null);

  // The key stands for the settings' content; the ref carries the object itself.
  useEffect(() => {
    setDraft(normalizeSettings(savedSettingsRef.current));
    setApiKeyDraft("");
    setClearApiKey(false);
  }, [savedSettingsKey]);

  useEffect(() => {
    if (!api) return undefined;
    let cancelled = false;
    api
      .llmStatus()
      .then((status) => {
        if (!cancelled) setSecretStorageAvailable(status.secretStorageAvailable);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api]);

  function apiKeyUpdate(): ApiKeyUpdate | undefined {
    if (clearApiKey) return { action: "clear" };
    if (apiKeyDraft.trim()) return { action: "replace", value: apiKeyDraft.trim() };
    return undefined;
  }

  useEffect(() => {
    applyThemePreference(draft.theme, undefined, { persist: false });
    return () => {
      applyThemePreference(settings.theme);
    };
  }, [draft.theme, settings.theme]);

  useEffect(() => {
    onLanguagePreview(draft.language);
    return () => onLanguagePreview(null);
  }, [draft.language, onLanguagePreview]);

  useEffect(() => {
    if (saveStatus !== "saved") return undefined;
    const timer = window.setTimeout(() => setSaveStatus("idle"), 2500);
    return () => window.clearTimeout(timer);
  }, [saveStatus]);
  const dirty = settingsChanged(draft, settings) || Boolean(apiKeyDraft.trim()) || clearApiKey;
  // The sections the unsaved changes are in, marked in the list, so a change
  // made in one section is not forgotten after moving to another.
  const changedSections = useMemo(() => {
    const changed = new Set<SettingsSection>();
    const saved = normalizeSettings(settings);
    const current = normalizeSettings(draft);
    const same = (left: unknown, right: unknown) => stableJson(left) === stableJson(right);
    if (
      current.kubectlPath !== saved.kubectlPath ||
      !same(current.logHistory, saved.logHistory) ||
      current.directApi !== saved.directApi ||
      current.theme !== saved.theme ||
      current.language !== saved.language ||
      normalizeRefreshIntervalSeconds(current.refreshIntervalSeconds) !== normalizeRefreshIntervalSeconds(saved.refreshIntervalSeconds)
    )
      changed.add("general");
    if (!same(normalizeSshSettings(current.ssh), normalizeSshSettings(saved.ssh))) changed.add("ssh");
    if (!same(current.llm, saved.llm) || apiKeyDraft.trim() || clearApiKey) changed.add("llm");
    return changed;
  }, [draft, settings, apiKeyDraft, clearApiKey]);
  // The application asks before leaving a section; it has to know there is
  // something to lose, and that there is nothing once this panel is gone.
  useEffect(() => {
    onDirtyChange?.(dirty || clusterEditorDirty);
  }, [dirty, clusterEditorDirty, onDirtyChange]);
  useEffect(
    () => () => {
      onDirtyChange?.(false);
    },
    [onDirtyChange],
  );
  const selectedRefreshInterval = normalizeRefreshIntervalSeconds(draft.refreshIntervalSeconds);
  const sshSettings = normalizeSshSettings(draft.ssh);
  const llmSettings = normalizeLlmSettings(draft.llm);
  const changedProvider = llmSettings.apiKeyConfigured && llmSettings.baseUrl.trim() !== settings.llm?.baseUrl?.trim();
  const setSshSettings = (patch: Partial<Settings["ssh"]>) => setDraft({ ...draft, ssh: normalizeSshSettings({ ...sshSettings, ...patch }) });
  const setLlmSettings = (patch: Partial<Settings["llm"]>) => {
    if (patch.baseUrl !== undefined && patch.baseUrl.trim() !== llmSettings.baseUrl.trim()) setApiKeyDraft("");
    setDraft({ ...draft, llm: normalizeLlmSettings({ ...llmSettings, ...patch }) });
  };
  const saveDraft = async () => {
    if (changedProvider && !apiKeyUpdate()) {
      setSaveStatus("error");
      setSaveError(t("llm.changedProvider"));
      return;
    }
    setSaveStatus("saving");
    setSaveError("");
    try {
      const normalizedSsh = normalizeSshSettings({
        ...sshSettings,
        defaultUsername: sshSettings.defaultUsername.trim(),
        defaultPort: normalizeSshPort(sshSettings.defaultPort),
        jumpHost: sshSettings.jumpHost.trim(),
        jumpPort: normalizeSshPort(sshSettings.jumpPort),
        jumpUsername: sshSettings.jumpUsername.trim(),
      });
      await Promise.resolve(
        save(
          {
            ...draft,
            refreshIntervalSeconds: selectedRefreshInterval,
            llm: normalizeLlmSettings(llmSettings),
            ssh: normalizedSsh,
          },
          apiKeyUpdate(),
        ),
      );
      setApiKeyDraft("");
      setClearApiKey(false);
      setSaveStatus("saved");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setSaveError(message);
      setSaveStatus("error");
    }
  };
  const testVersion = useRef(0);
  useEffect(() => {
    setLlmTestStatus("idle");
    setLlmTestMessage("");
    return () => {
      testVersion.current++;
    };
  }, [JSON.stringify(llmSettings), apiKeyDraft, clearApiKey, api]);
  const testLlmConnection = async () => {
    const version = ++testVersion.current;
    if (!api) return;
    setLlmTestStatus("testing");
    setLlmTestMessage("");
    try {
      const result = await api.testLlm(normalizeLlmSettings(llmSettings), apiKeyUpdate());
      if (testVersion.current !== version) return;
      setLlmTestStatus(result.ok ? "success" : "error");
      setLlmTestMessage(result.ok ? t("llm.connectionSuccessful") : `${t("llm.connectionFailed")}: ${result.message}`);
    } catch (error) {
      if (testVersion.current !== version) return;
      const message = toErrorInfo(error).message;
      setLlmTestStatus("error");
      setLlmTestMessage(`${t("llm.connectionFailed")}: ${message}`);
    }
  };
  const llmCard = (
    <div className="settings-card settings-llm-card">
      <h3>{t("llm.settingsTitle")}</h3>
      <p className="settings-hint">{t("llm.settingsDescription")}</p>
      <label className="settings-checkbox">
        <input type="checkbox" checked={llmSettings.enabled} onChange={(event) => setLlmSettings({ enabled: event.target.checked })} />
        {t("llm.enable")}
      </label>
      <div className="settings-grid-two">
        <label>
          {t("llm.provider")}
          <select value={llmSettings.provider} onChange={(event) => setLlmSettings({ provider: event.target.value as Settings["llm"]["provider"] })}>
            <option value="openai_compatible">{t("llm.provider.openaiCompatible")}</option>
          </select>
        </label>
        <label>
          {t("llm.baseUrl")}
          <input value={llmSettings.baseUrl} onChange={(event) => setLlmSettings({ baseUrl: event.target.value })} placeholder="http://127.0.0.1:1234/v1" />
        </label>
        <label>
          {t("llm.model")}
          <input value={llmSettings.model} onChange={(event) => setLlmSettings({ model: event.target.value })} placeholder="local-model" />
        </label>
        <label>
          {t("llm.apiKey")}
          <input
            type="password"
            value={apiKeyDraft}
            onChange={(event) => {
              setApiKeyDraft(event.target.value);
              if (event.target.value) setClearApiKey(false);
            }}
            placeholder={llmSettings.apiKeyConfigured && !changedProvider ? t("llm.apiKeyConfigured") : ""}
            autoComplete="off"
          />
        </label>
        <label>
          {t("llm.temperature")}
          <input type="number" min="0" max="2" step="0.1" value={llmSettings.temperature} onChange={(event) => setLlmSettings({ temperature: Number(event.target.value) })} />
        </label>
        <label>
          {t("llm.timeout")}
          <input type="number" min="1" max="600" value={llmSettings.timeoutSeconds} onChange={(event) => setLlmSettings({ timeoutSeconds: Number(event.target.value) })} />
        </label>
        <label>
          {t("llm.maxContextChars")}
          <input type="number" min="1000" max="250000" step="1000" value={llmSettings.maxContextChars} onChange={(event) => setLlmSettings({ maxContextChars: Number(event.target.value) })} />
        </label>
        <label>
          {t("llm.maxOutputTokens")}
          <input type="number" value={llmSettings.maxOutputTokens} onChange={(event) => setLlmSettings({ maxOutputTokens: Number(event.target.value) })} />
        </label>
      </div>
      {changedProvider && !apiKeyUpdate() ? <p className="settings-warning">{t("llm.changedProvider")}</p> : null}
      {llmSettings.apiKeyConfigured ? (
        <label className="settings-checkbox">
          <input
            type="checkbox"
            checked={clearApiKey}
            onChange={(event) => {
              setClearApiKey(event.target.checked);
              if (event.target.checked) setApiKeyDraft("");
            }}
          />
          {t("llm.apiKeyClear")}
        </label>
      ) : null}
      {secretStorageAvailable === false ? <p className="settings-warning">{t("llm.secretStorageUnavailable")}</p> : null}
      <div className="settings-actions settings-llm-actions">
        <button onClick={() => void testLlmConnection()} disabled={!api || llmTestStatus === "testing"}>
          {llmTestStatus === "testing" ? t("llm.testing") : t("llm.testConnection")}
        </button>
        {llmTestStatus !== "idle" && llmTestStatus !== "testing" ? <span className={`settings-save-feedback ${llmTestStatus === "error" ? "error" : "success"}`}>{llmTestMessage}</span> : null}
      </div>
    </div>
  );

  return (
    <section className="settings-panel">
      {/* The save button used to sit halfway down, under the LLM section, where
          a change to the theme at the top left it out of sight. It stays in
          view now, and says when there is something to save. */}
      <div className="settings-save-bar">
        <h2>{t("nav.settings")}</h2>
        <div className="settings-actions">
          {dirty && saveStatus !== "saving" ? <span className="settings-unsaved">{t("settings.unsaved")}</span> : null}
          {saveStatus !== "idle" && saveStatus !== "saving" ? (
            <span className={`settings-save-feedback ${saveStatus === "error" ? "error" : "success"}`}>
              {saveStatus === "error" ? `${t("settings.saveFailed")}: ${saveError}` : t("settings.saved")}
            </span>
          ) : null}
          <button className="primary" onClick={() => void saveDraft()} disabled={saveStatus === "saving" || !dirty}>
            {saveStatus === "saving" ? t("settings.saving") : t("settings.save")}
          </button>
        </div>
      </div>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label={t("nav.settings")}>
          {SETTINGS_SECTIONS.map((item) => {
            const Icon = item.icon;
            const changed = changedSections.has(item.id) || (item.id === "clusters" && clusterEditorDirty);
            return (
              <button key={item.id} type="button" className={section === item.id ? "active" : ""} aria-current={section === item.id ? "page" : undefined} onClick={() => chooseSection(item.id)}>
                <Icon size={16} aria-hidden="true" />
                <span>{t(`settings.section.${item.id}`)}</span>
                {changed ? <span className="settings-nav-dirty" title={t("settings.unsaved")} aria-label={t("settings.unsaved")} /> : null}
              </button>
            );
          })}
        </nav>
        <fieldset className="settings-content" disabled={saveStatus === "saving"}>
          {section === "general" ? (
            <>
              <div className="settings-card">
                <h3>{t("settings.section.general")}</h3>
                <p className="settings-hint">{t("settings.section.generalHint")}</p>
                <div className="settings-grid-two settings-general-grid">
                  <label>
                    {t("settings.kubectlPath")}
                    <input value={draft.kubectlPath} onChange={(event) => setDraft({ ...draft, kubectlPath: event.target.value })} />
                  </label>
                  <label>
                    {t("settings.language")}
                    <select value={draft.language} onChange={(event) => setDraft({ ...draft, language: event.target.value as Settings["language"] })}>
                      <option value="system">{t("settings.language.system")}</option>
                      <option value="ru">{t("settings.language.ru")}</option>
                      <option value="en">{t("settings.language.en")}</option>
                    </select>
                  </label>
                  <label>
                    {t("settings.refresh")}
                    <select value={String(selectedRefreshInterval)} onChange={(event) => setDraft({ ...draft, refreshIntervalSeconds: Number(event.target.value) })}>
                      {REFRESH_INTERVAL_OPTIONS_SECONDS.map((seconds) => (
                        <option key={seconds} value={seconds}>
                          {seconds === 0 ? t("settings.refresh.off") : t(`settings.refresh.${seconds}s`)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <label className="settings-checkbox">
                  <input type="checkbox" checked={draft.directApi !== false} onChange={(event) => setDraft({ ...draft, directApi: event.target.checked })} />
                  {t("settings.directApi")}
                </label>
                <p className="settings-hint">{t("settings.directApiHint")}</p>
                <div className="settings-card-footer">
                  <button className="secondary-btn" type="button" onClick={() => window.kubedeck.openLogsFolder()}>
                    {t("settings.logs")}
                  </button>
                </div>
              </div>
              <div className="settings-card">
                <h3>{t("settings.logHistory")}</h3>
                <p className="settings-hint">{t("settings.logHistoryHint")}</p>
                <div className="settings-grid-two">
                  {(Object.keys(logLimitOptions) as (keyof LogLimits)[]).map((key) => (
                    <label key={key}>
                      {t("settings.logHistory." + key)}
                      <select value={draft.logHistory[key]} onChange={(event) => setDraft({ ...draft, logHistory: normalizeLogLimits({ ...draft.logHistory, [key]: Number(event.target.value) }) })}>
                        {logLimitOptions[key].map((n) => (
                          <option key={n} value={n} disabled={key === "sessionMiB" && n > draft.logHistory.totalMiB}>
                            {n.toLocaleString()}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
              </div>
              <div className="settings-card">
                <fieldset className="theme-picker">
                  <legend>{t("settings.theme")}</legend>
                  <div className="theme-picker-grid">
                    {THEME_OPTIONS.map((theme) => (
                      <label className={`theme-option${draft.theme === theme.id ? " active" : ""}`} key={theme.id}>
                        <input type="radio" name="theme" value={theme.id} checked={draft.theme === theme.id} onChange={() => setDraft({ ...draft, theme: theme.id })} />
                        <span className="theme-preview" aria-hidden="true">
                          {theme.preview.map((color) => (
                            <span key={color} style={{ backgroundColor: color }} />
                          ))}
                        </span>
                        <span className="theme-option-copy">
                          <strong>{t(theme.labelKey)}</strong>
                          <small>{t(theme.descriptionKey)}</small>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              </div>
            </>
          ) : null}
          <ClusterPanel
            hidden={section !== "clusters"}
            clusters={clusters}
            activeCluster={activeCluster}
            openingClusterId={openingClusterId}
            importKubeconfig={importKubeconfig}
            openCluster={openCluster}
            editingClusterId={kubeconfigCluster?.id}
            connectedClusterIds={connectedClusterIds}
            removeCluster={removeCluster}
            editKubeconfig={setKubeconfigCluster}
            reorderClusters={reorderClusters}
            reorderingClusters={reorderingClusters}
            t={t}
          />
          {section === "ssh" ? (
            <>
              <div className="settings-card settings-ssh-card">
                <h3>{t("settings.ssh.title")}</h3>
                <p className="settings-hint">{t("settings.ssh.description")}</p>
                <div className="settings-grid-two">
                  <label>
                    {t("settings.ssh.defaultUsername")}
                    <input value={sshSettings.defaultUsername} onChange={(event) => setSshSettings({ defaultUsername: event.target.value })} placeholder="pronin.mv_adm" />
                  </label>
                  <label>
                    {t("settings.ssh.defaultPort")}
                    <input type="number" min="1" max="65535" value={sshSettings.defaultPort} onChange={(event) => setSshSettings({ defaultPort: normalizeSshPort(event.target.value) })} />
                  </label>
                  <label>
                    {t("settings.ssh.defaultAuthMethod")}
                    <select value={sshSettings.defaultAuthMethod} onChange={(event) => setSshSettings({ defaultAuthMethod: event.target.value as SshAuthMethod })}>
                      <option value="agent">{t("settings.ssh.auth.agent")}</option>
                      <option value="password">{t("settings.ssh.auth.password")}</option>
                      <option value="privateKey">{t("settings.ssh.auth.privateKey")}</option>
                    </select>
                  </label>
                </div>
                <label className="settings-checkbox">
                  <input type="checkbox" checked={sshSettings.useJumpHost} onChange={(event) => setSshSettings({ useJumpHost: event.target.checked })} />
                  {t("settings.ssh.useJumpHost")}
                </label>
                {sshSettings.useJumpHost ? (
                  <div className="settings-grid-two">
                    <label>
                      {t("settings.ssh.jumpHost")}
                      <input value={sshSettings.jumpHost} onChange={(event) => setSshSettings({ jumpHost: event.target.value })} placeholder="jump.example.local" />
                    </label>
                    <label>
                      {t("settings.ssh.jumpPort")}
                      <input type="number" min="1" max="65535" value={sshSettings.jumpPort} onChange={(event) => setSshSettings({ jumpPort: normalizeSshPort(event.target.value) })} />
                    </label>
                    <label>
                      {t("settings.ssh.jumpUsername")}
                      <input
                        value={sshSettings.jumpUsername}
                        onChange={(event) => setSshSettings({ jumpUsername: event.target.value })}
                        placeholder={sshSettings.defaultUsername || t("settings.ssh.sameAsTarget")}
                      />
                    </label>
                    <label>
                      {t("settings.ssh.jumpAuthMethod")}
                      <select value={sshSettings.jumpAuthMethod} onChange={(event) => setSshSettings({ jumpAuthMethod: event.target.value as SshAuthMethod })}>
                        <option value="agent">{t("settings.ssh.auth.agent")}</option>
                        <option value="password">{t("settings.ssh.auth.password")}</option>
                        <option value="privateKey">{t("settings.ssh.auth.privateKey")}</option>
                      </select>
                    </label>
                  </div>
                ) : null}
                <p className="settings-warning">{t("settings.ssh.noSecrets")}</p>
              </div>
              <KnownSshHostsCard api={api} t={t} onError={onError} />
            </>
          ) : null}
          {section === "llm" ? llmCard : null}
          {section === "diagnostics" ? (
            <>
              <ResourceCacheDiagnostics api={api} activeCluster={activeCluster} t={t} onError={onError} />
              <WatchDiagnostics api={api} activeCluster={activeCluster} selectedNamespaces={selectedNamespaces} resourceTab={resourceTab} t={t} onError={onError} />
            </>
          ) : null}
          {section === "activity" ? <AuditPanel api={api} t={t} onError={onError} /> : null}
        </fieldset>
      </div>
      {kubeconfigCluster ? (
        <KubeconfigEditorModal
          key={kubeconfigCluster.id}
          api={api}
          cluster={kubeconfigCluster}
          t={t}
          editIdentity
          onClose={() => setKubeconfigCluster(null)}
          onSaved={onKubeconfigSaved}
          onSaveIdentity={saveClusterIdentity}
          onDirtyChange={setClusterEditorDirty}
        />
      ) : null}
    </section>
  );
}

function KnownSshHostsCard({ api, t, onError }: { api: KnownHostsApi | null; t: (key: string) => string; onError: (error: ErrorInfo | null) => void }) {
  const [hosts, setHosts] = useState<KnownSshHost[]>([]);
  const [loading, setLoading] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (!api) return undefined;
    const controller = new AbortController();
    setLoading(true);
    api
      .knownSshHosts(controller.signal)
      .then((response) => setHosts(response.items ?? []))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) onError(toErrorInfo(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [api, reloadToken, onError]);

  async function forget(host: KnownSshHost) {
    if (!api) return;
    try {
      await api.forgetKnownSshHost(host.host, host.port);
      setReloadToken((value) => value + 1);
    } catch (error) {
      onError(toErrorInfo(error));
    }
  }

  return (
    <div className="settings-card settings-known-hosts-card">
      <h3>{t("settings.ssh.knownHosts.title")}</h3>
      <p className="settings-hint">{t("settings.ssh.knownHosts.description")}</p>
      {hosts.length === 0 ? (
        <p className="settings-hint">{loading ? "…" : t("settings.ssh.knownHosts.empty")}</p>
      ) : (
        <table className="settings-known-hosts">
          <thead>
            <tr>
              <th>{t("settings.ssh.knownHosts.host")}</th>
              <th>{t("settings.ssh.knownHosts.algorithm")}</th>
              <th>{t("settings.ssh.knownHosts.fingerprint")}</th>
              <th>{t("settings.ssh.knownHosts.rememberedAt")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {hosts.map((host) => (
              <tr key={`${host.host}:${host.port}`}>
                <td>
                  {host.host}:{host.port}
                </td>
                <td>{host.algorithm}</td>
                <td className="settings-known-hosts-fingerprint" title={host.fingerprint}>
                  {host.fingerprint}
                </td>
                <td>{host.rememberedAt.slice(0, 19).replace("T", " ")}</td>
                {/* A plain cell: the flex "row-actions" class on a td took it out of the
                    table's columns, so every row came out narrower than the header
                    and the Forget button was cut off at its edge. */}
                <td className="settings-known-hosts-action">
                  <button className="secondary-btn" type="button" onClick={() => void forget(host)}>
                    {t("settings.ssh.knownHosts.forget")}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="settings-actions">
        <button type="button" disabled={!api || loading} onClick={() => setReloadToken((value) => value + 1)}>
          {t("settings.ssh.knownHosts.reload")}
        </button>
      </div>
    </div>
  );
}

// Whether the form differs from what is saved. Both sides go through the same
// normalisation, so opening the panel is not a change, and neither is putting a
// value back the way it was.
function settingsChanged(draft: Settings, saved: Settings): boolean {
  return comparableSettings(draft) !== comparableSettings(saved);
}

function comparableSettings(settings: Settings): string {
  const normalized = normalizeSettings(settings);
  return stableJson({ ...normalized, refreshIntervalSeconds: normalizeRefreshIntervalSeconds(normalized.refreshIntervalSeconds), ssh: normalizeSshSettings(normalized.ssh) });
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

function normalizeSettings(settings: Settings): Settings {
  return {
    ...normalizeSettingsSsh(settings),
    // Settings saved before the option existed read as on, as the backend does.
    directApi: settings.directApi !== false,
    logHistory: normalizeLogLimits(settings.logHistory),
    llm: normalizeLlmSettings(settings.llm),
  };
}

function normalizeLlmSettings(settings: Partial<Settings["llm"]> | undefined): Settings["llm"] {
  return {
    enabled: Boolean(settings?.enabled),
    provider: "openai_compatible",
    baseUrl: settings?.baseUrl ?? "",
    model: settings?.model ?? "",
    apiKeyConfigured: Boolean(settings?.apiKeyConfigured),
    temperature: clampNumber(settings?.temperature, 0, 2, 0.2),
    timeoutSeconds: clampNumber(settings?.timeoutSeconds, 1, 600, 60),
    maxContextChars: clampNumber(settings?.maxContextChars, 1000, 250000, 60000),
    maxOutputTokens: clampNumber(settings?.maxOutputTokens, 256, 32768, 4096),
  };
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const numberValue = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numberValue)) return fallback;
  return Math.min(max, Math.max(min, numberValue));
}
