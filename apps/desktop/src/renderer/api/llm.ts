import type { ApiKeyUpdate, LlmAnalyzeResourceRequest, LlmAnalyzeResourceResponse, LlmPromptPreviewResponse, LlmStatus, LlmTestResponse, Settings } from "../types";
import type { ApiTransport } from "./transport";

export function createLlmApi(client: Pick<ApiTransport, "request">) {
  return {
    llmStatus() {
      return client.request<LlmStatus>("/llm/status");
    },

    testLlm(settings?: Settings["llm"], apiKeyUpdate?: ApiKeyUpdate) {
      return client.request<LlmTestResponse>("/llm/test", {
        method: "POST",
        body: JSON.stringify({ ...(settings ? { settings } : {}), apiKeyUpdate }),
      });
    },

    analyzeResourceWithLlm(request: LlmAnalyzeResourceRequest) {
      return client.request<LlmAnalyzeResourceResponse>("/llm/analyze-resource", { method: "POST", body: JSON.stringify(request) });
    },
    previewLlmResourcePrompt(request: LlmAnalyzeResourceRequest) {
      return client.request<LlmPromptPreviewResponse>("/llm/preview-resource-prompt", { method: "POST", body: JSON.stringify(request) });
    },
  };
}
