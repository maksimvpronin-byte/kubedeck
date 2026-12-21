import { useState } from "react";
import type { SecretKeyInfo } from "../types";

export type SubmittedKey = { key: string; encoded: string };
interface Draft {
  origin: string | null;
  encoded: string | null;
  invalid?: string;
  conflict: boolean;
}

// A read may finish after other keys were edited. Reconcile the latest drafts,
// including keys absent from the response, against one server snapshot.
export function useSecretDrafts() {
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>());
  function revert(key: string) {
    setDrafts((current) => {
      const next = new Map(current);
      next.delete(key);
      return next;
    });
  }
  function edit(key: string, original: string | null, encoded: string | null, input: string) {
    if (encoded !== null && encoded === original) {
      revert(key);
      return;
    }
    setDrafts((current) => {
      const previous = current.get(key);
      return new Map(current).set(key, { origin: previous ? previous.origin : original, encoded, invalid: encoded === null ? input : undefined, conflict: previous?.conflict ?? false });
    });
  }
  function reconcile(keys: SecretKeyInfo[], submitted?: SubmittedKey) {
    const live = new Map(keys.map((item) => [item.key, item.encoded]));
    setDrafts((current) => {
      const next = new Map<string, Draft>();
      for (const [key, draft] of current) {
        const value = live.get(key);
        if (draft.encoded !== null && value === draft.encoded) continue;
        next.set(key, { ...draft, conflict: draft.conflict || key === submitted?.key || value !== draft.origin });
      }
      return next;
    });
    return submitted !== undefined && live.get(submitted.key) === submitted.encoded;
  }
  function detachDrafts() {
    setDrafts((current) => new Map(Array.from(current, ([key, draft]) => [key, { ...draft, origin: null, conflict: true }])));
  }
  return { drafts, detachDrafts, edit, revert, reconcile, clear: () => setDrafts(new Map()) };
}
