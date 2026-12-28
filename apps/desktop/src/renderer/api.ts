import { createClustersApi } from "./api/clusters";
import { createLlmApi } from "./api/llm";
import { createLogsApi } from "./api/logs";
import { createPortForwardsApi } from "./api/portForwards";
import { createResourceActionsApi } from "./api/resourceActions";
import { createResourcesApi } from "./api/resources";
import { createSecretsApi } from "./api/secrets";
import { createSettingsApi } from "./api/settings";
import { createTerminalApi } from "./api/terminal";
import { type ApiTransport, fetchApi, readApiResponse } from "./api/transport";
import { createWatchApi } from "./api/watch";
import { websocketUrl } from "./api/websocket";

export type { BulkActionResult, BulkActionTarget } from "./api/resourceActions";
export { ApiError } from "./api/transport";

function createEndpoints(transport: ApiTransport) {
  return {
    ...createSettingsApi(transport),
    ...createLlmApi(transport),
    ...createClustersApi(transport),
    ...createResourcesApi(transport),
    ...createWatchApi(transport),
    ...createSecretsApi(transport),
    ...createResourceActionsApi(transport),
    ...createLogsApi(transport),
    ...createTerminalApi(transport),
    ...createPortForwardsApi(transport),
  };
}

export interface ApiClient extends ReturnType<typeof createEndpoints> {}

export class ApiClient {
  constructor(
    private baseUrl: string,
    private token: string,
  ) {
    Object.assign(
      this,
      createEndpoints({
        request: (path, init) => this.request(path, init),
        fetchRaw: (path, init) => fetchApi(baseUrl, token, path, init),
        socketUrl: (path, params) => websocketUrl(baseUrl, token, path, params),
      }),
    );
  }

  async request<T>(path: string, init?: RequestInit): Promise<T> {
    return readApiResponse<T>(await fetchApi(this.baseUrl, this.token, path, init));
  }
}
