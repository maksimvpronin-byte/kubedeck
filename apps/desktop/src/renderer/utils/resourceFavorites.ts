const KEY = "kubedeck.favoriteResourceTypes";

export function readResourceFavorites(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((item): item is string => typeof item === "string" && /^[a-z][a-z0-9.-]*$/.test(item)))];
  } catch {
    return [];
  }
}

export function saveResourceFavorites(resources: string[]): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(resources));
  } catch {
    // A blocked store must not stop navigation in the current session.
  }
}
