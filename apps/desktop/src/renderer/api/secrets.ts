import type { SecretKeysResponse, SecretRevealResponse } from "../types";
import type { ApiTransport } from "./transport";

export function createSecretsApi(client: Pick<ApiTransport, "request">) {
  return {
    secretKeys(clusterId: string, namespace: string, name: string, signal?: AbortSignal) {
      return client.request<SecretKeysResponse>(`/clusters/${clusterId}/secrets/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/keys`, { signal });
    },

    revealSecret(clusterId: string, namespace: string, name: string, key: string, expected: { uid: string; resourceVersion: string }) {
      return client.request<SecretRevealResponse>(`/clusters/${clusterId}/secrets/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/reveal`, {
        method: "POST",
        body: JSON.stringify({ key, uid: expected.uid, resourceVersion: expected.resourceVersion }),
      });
    },

    auditSecretCopy(clusterId: string, namespace: string, name: string, key: string) {
      return client.request<{ ok: boolean }>(`/clusters/${clusterId}/secrets/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/copy`, { method: "POST", body: JSON.stringify({ key }) });
    },

    // The value goes as base64, written to the Secret as it is.
    updateSecret(clusterId: string, namespace: string, name: string, key: string, encoded: string, expected: { uid: string; resourceVersion: string }) {
      return client.request<{ ok: boolean }>(`/clusters/${clusterId}/secrets/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/update`, {
        method: "POST",
        body: JSON.stringify({ key, encoded, uid: expected.uid, resourceVersion: expected.resourceVersion }),
      });
    },
  };
}
