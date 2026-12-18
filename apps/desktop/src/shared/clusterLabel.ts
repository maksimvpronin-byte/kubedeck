// The rail has room for four letters or digits, not arbitrary punctuation.
export function normalizeClusterLabel(value: string): string {
  return [...value.toUpperCase().replace(/[^\p{L}\p{N}]/gu, "")].slice(0, 4).join("");
}
