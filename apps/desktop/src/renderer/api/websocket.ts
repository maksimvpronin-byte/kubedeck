export function websocketUrl(baseUrl: string, token: string, path: string, params?: URLSearchParams): URL {
  const url = new URL(baseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = path;
  params?.forEach((value, key) => url.searchParams.set(key, value));
  url.searchParams.set("token", token);
  return url;
}
