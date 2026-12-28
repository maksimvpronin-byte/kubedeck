import { useEffect, useRef } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { ResourceListApi } from "../api/contracts";
import type { ErrorInfo, ResourceRow } from "../types";
import { asErrorInfo, isAbortError } from "../utils/errors";

interface UseCrdDefinitionsOptions {
  api: ResourceListApi | null;
  clusterId?: string;
  revision?: number;
  // Whether the rows already hold this cluster's definitions.
  loaded: boolean;
  setRows: Dispatch<SetStateAction<Record<string, ResourceRow[]>>>;
  onError: (error: ErrorInfo) => void;
}

// The CRD list feeds the navigation tree and the palette of whichever cluster
// is active. A cluster left before its list arrived must not publish it - its
// definitions would show up under the next cluster, and its error in place of
// that cluster's state - so the request belongs to the cluster it was made for
// and is cancelled with it.
export function useCrdDefinitions({ api, clusterId, revision = 0, loaded, setRows, onError }: UseCrdDefinitionsOptions) {
  const lastRevision = useRef(revision);
  const loadedClusterRef = useRef<string | null>(null);
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    if (!api || !clusterId) {
      loadedClusterRef.current = null;
      return undefined;
    }
    if (lastRevision.current !== revision) {
      lastRevision.current = revision;
      loadedClusterRef.current = null;
    }
    if (loadedClusterRef.current === clusterId && loadedRef.current) return undefined;
    loadedClusterRef.current = clusterId;
    const controller = new AbortController();
    let settled = false;
    api
      .resources(clusterId, "customresourcedefinitions", "_cluster", controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        settled = true;
        setRows((current) => ({ ...current, customresourcedefinitions: response.items }));
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        settled = true;
        loadedClusterRef.current = null;
        onErrorRef.current(asErrorInfo(err));
      });
    return () => {
      if (settled) return;
      controller.abort();
      // Unfinished, so nothing was loaded: coming back has to ask again.
      if (loadedClusterRef.current === clusterId) loadedClusterRef.current = null;
    };
  }, [api, clusterId, revision, setRows]);
}
