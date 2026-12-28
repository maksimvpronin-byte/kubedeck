import type { ErrorInfo } from "../types";

export class ApiError extends Error {
  info: ErrorInfo;

  constructor(info: ErrorInfo) {
    super(info.message);
    this.info = info;
  }
}

async function parseApiErrorResponse(response: Response): Promise<ErrorInfo> {
  let detail: ErrorInfo = { code: "HTTP_ERROR", message: response.statusText, rawStderr: "", commandPreview: "" };
  const text = await response.text();
  try {
    const body = JSON.parse(text);
    if (isErrorInfo(body.detail)) {
      detail = body.detail;
    } else if (typeof body.detail === "string") {
      detail.message = body.detail || response.statusText;
    }
  } catch {
    detail.message = text || response.statusText;
  }
  return detail;
}

function isErrorInfo(value: unknown): value is ErrorInfo {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.code === "string" && typeof candidate.message === "string" && typeof candidate.rawStderr === "string" && typeof candidate.commandPreview === "string";
}

export function fetchApi(baseUrl: string, token: string, path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "X-KubeDeck-Token": token,
      ...(init?.headers ?? {}),
    },
  });
}

export async function checkApiResponse(response: Response): Promise<void> {
  if (!response.ok) {
    throw new ApiError(await parseApiErrorResponse(response));
  }
}

export async function readApiResponse<T>(response: Response): Promise<T> {
  await checkApiResponse(response);
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return (await response.json()) as T;
  }
  return (await response.text()) as T;
}

export interface ApiTransport {
  request<T>(path: string, init?: RequestInit): Promise<T>;
  fetchRaw(path: string, init?: RequestInit): Promise<Response>;
  socketUrl(path: string, params?: URLSearchParams): URL;
}
