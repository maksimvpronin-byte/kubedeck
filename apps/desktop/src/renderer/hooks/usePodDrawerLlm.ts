import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ErrorInfo } from "../types";

export interface LlmAnswer {
  answer: string;
  model: string;
  elapsedMs: number;
  contextChars: number;
  truncated: boolean;
}

export interface PodDrawerLlmState extends LlmAnswer {
  loading: boolean;
  error: ErrorInfo | null;
  setLoading: (value: boolean) => void;
  setError: (error: ErrorInfo | null) => void;
  setAnswer: (value: LlmAnswer) => void;
}

const EMPTY: LlmAnswer = { answer: "", model: "", elapsedMs: 0, contextChars: 0, truncated: false };

// An analysis belongs to the object it was run against: moving the drawer to
// another object has to clear it, or the previous pod's answer stays on screen
// under the new pod's name.
export function usePodDrawerLlm(currentObjectKey: string): PodDrawerLlmState {
  const [loading, setLoadingState] = useState(false);
  const [error, setErrorState] = useState<ErrorInfo | null>(null);
  const [result, setResult] = useState<LlmAnswer>(EMPTY);
  // The object an analysis was started for. The tab that starts it can be
  // unmounted (another tab opened, another object selected) while this state
  // lives on, so the check that the answer still belongs here is made here:
  // an answer, error or end of loading for another object is dropped.
  const owner = useMemo(() => ({ currentObjectKey }), [currentObjectKey]);
  const active = useRef(owner);
  useLayoutEffect(() => {
    active.current = owner;
    setLoadingState(false);
    setErrorState(null);
    setResult(EMPTY);
  }, [owner]);

  const setLoading = useCallback(
    (value: boolean) => {
      if (active.current !== owner) return;
      setLoadingState(value);
    },
    [owner],
  );
  const setError = useCallback(
    (value: ErrorInfo | null) => {
      if (active.current !== owner) return;
      setErrorState(value);
    },
    [owner],
  );
  const setAnswer = useCallback(
    (value: LlmAnswer) => {
      if (active.current !== owner) return;
      setResult(value);
    },
    [owner],
  );

  return { ...result, loading, error, setLoading, setError, setAnswer };
}
