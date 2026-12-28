import type { ApiKeyUpdate, AppConfig, AuditResponse, BackendInfo, Settings } from "../types";
import type { ApiTransport } from "./transport";

export function createSettingsApi(client: Pick<ApiTransport, "request">) {
  return {
    health() {
      return client.request<{ ok: boolean }>("/health");
    },

    config() {
      return client.request<AppConfig>("/config");
    },

    appInfo(signal?: AbortSignal) {
      return client.request<BackendInfo>("/app/info", { signal });
    },

    updateSettings(settings: Settings, apiKeyUpdate?: ApiKeyUpdate) {
      return client.request<AppConfig>("/settings", { method: "PUT", body: JSON.stringify({ settings, apiKeyUpdate }) });
    },
    kubectlStatus() {
      return client.request<{ ok: boolean; version: { gitVersion?: string }; commandPreview: string }>("/kubectl/status");
    },
    audit(limit = 200, signal?: AbortSignal) {
      return client.request<AuditResponse>(`/audit?limit=${encodeURIComponent(String(limit))}`, { signal });
    },
  };
}
