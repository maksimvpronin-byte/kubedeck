import { useEffect, useMemo, useRef, useState } from "react";
import type { ProblemsApi } from "../api/contracts";
import type { Cluster, ErrorInfo, ProblemsSummary, ResourceRow, Settings } from "../types";
import { asErrorInfo, isAbortError } from "../utils/errors";
import { pageHidden } from "../utils/pageVisibility";
import { getAutoRefreshIntervalSeconds, shouldSkipSilentRefresh } from "../utils/refresh";
import { refreshActionLabels } from "./AsyncActionButton";
import { ErrorPanel } from "./ErrorPanel";
import { PriorityProblems, ProblemsControls, ProblemsEmptyState, ProblemsGuidance, ProblemsSummaryBar } from "./ProblemsPanelParts";
import { categoryLabel, problemAdvice, problemCategory, problemDiagnosticText, problemOpenLocator, readString, rowKey, type SeverityFilter, summarizeGuidance, uniqueSorted } from "./problemsModel";
import { ResourceTable } from "./ResourceTable";

export function ProblemsPanel({
  api,
  cluster,
  settings,
  copyLabel,
  t,
  onOpenResource,
  onOpenEvents,
}: {
  api: ProblemsApi | null;
  cluster: Cluster | null;
  settings: Settings | undefined;
  copyLabel: string;
  t: (key: string) => string;
  onOpenResource: (row: ResourceRow) => void;
  onOpenEvents?: () => void;
}) {
  const [problems, setProblems] = useState<ResourceRow[]>([]);
  const [summary, setSummary] = useState<ProblemsSummary | null>(null);
  const [partialErrors, setPartialErrors] = useState<Array<ErrorInfo & { resource?: string; namespace?: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [localError, setLocalError] = useState<ErrorInfo | null>(null);
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>("all");
  const [namespaceFilter, setNamespaceFilter] = useState("*");
  const [kindFilter, setKindFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [copiedProblemId, setCopiedProblemId] = useState<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  // A switch of cluster used to leave the previous cluster's problems on screen
  // until the new list arrived - for good if it did not - and kept its namespace
  // and kind filters, which on another cluster usually match nothing.
  const [shownClusterId, setShownClusterId] = useState(cluster?.id ?? "");
  if (shownClusterId !== (cluster?.id ?? "")) {
    setShownClusterId(cluster?.id ?? "");
    setProblems([]);
    setSummary(null);
    setPartialErrors([]);
    setLocalError(null);
    setNamespaceFilter("*");
    setKindFilter("all");
  }

  async function refreshProblems(silent = false) {
    if (!api || !cluster) return false;
    if (shouldSkipSilentRefresh(silent, requestRef.current !== null)) return false;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    if (!silent) setLoading(true);
    try {
      const response = await api.problems(cluster.id, controller.signal);
      if (controller.signal.aborted || requestRef.current !== controller) return false;
      setProblems(response.items);
      setSummary(response.summary);
      setPartialErrors(response.errors ?? []);
      setLocalError(null);
      return true;
    } catch (err) {
      if (controller.signal.aborted || requestRef.current !== controller || isAbortError(err)) return false;
      const info = asErrorInfo(err);
      setLocalError(info);
      return false;
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null;
        if (!silent) setLoading(false);
      }
    }
  }

  function openProblem(row: ResourceRow) {
    onOpenResource(problemOpenLocator(row));
  }

  function copyProblem(row: ResourceRow) {
    const text = problemDiagnosticText(row, cluster, t);
    if (!navigator.clipboard) return;
    const key = rowKey(row);
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopiedProblemId(key);
        window.setTimeout(() => {
          setCopiedProblemId((current) => (current === key ? null : current));
        }, 1800);
      },
      // A refused clipboard leaves the button as it was; it is not an error
      // worth a banner.
      () => undefined,
    );
  }

  useEffect(() => {
    refreshProblems();
    return () => {
      requestRef.current?.abort();
      setProblems([]);
      setPartialErrors([]);
    };
  }, [api, cluster?.id]);

  // Unlike the resource table, this panel keeps polling even when watches are
  // healthy - and deliberately so: a watch is opened for the one resource the
  // table shows, and while this panel is the active section there is no watch
  // open at all. There is nothing here for `shouldPollResources` to consult.
  useEffect(() => {
    if (!api || !cluster) return;
    const intervalSeconds = getAutoRefreshIntervalSeconds(settings);
    if (intervalSeconds <= 0) return;
    const timer = window.setInterval(() => {
      if (!pageHidden()) refreshProblems(true);
    }, intervalSeconds * 1000);
    return () => window.clearInterval(timer);
  }, [api, cluster?.id, settings?.refreshIntervalSeconds]);

  const enhancedProblems = useMemo<ResourceRow[]>(() => {
    return problems
      .filter((problem) => readString(problem, "resource") !== "events" && readString(problem, "kind").toLowerCase() !== "event" && readString(problem, "reason") !== "Restart threshold")
      .map((problem) => {
        const category = problemCategory(problem);
        const advice = problemAdvice(problem, t);
        return {
          ...problem,
          category,
          categoryLabel: categoryLabel(category, t),
          diagnosis: advice.summary,
          nextCheck: advice.nextCheck,
        } as ResourceRow;
      });
  }, [problems, t]);

  const namespaces = useMemo(() => uniqueSorted(enhancedProblems.map((item) => readString(item, "namespace")).filter(Boolean)), [enhancedProblems]);
  const kinds = useMemo(() => uniqueSorted(enhancedProblems.map((item) => readString(item, "kind")).filter(Boolean)), [enhancedProblems]);
  const categories = useMemo(() => uniqueSorted(enhancedProblems.map((item) => readString(item, "category")).filter(Boolean)), [enhancedProblems]);

  useEffect(() => {
    if (namespaceFilter === "*" || namespaces.includes(namespaceFilter)) return;
    setNamespaceFilter("*");
  }, [namespaceFilter, namespaces]);

  useEffect(() => {
    if (kindFilter === "all" || kinds.includes(kindFilter)) return;
    setKindFilter("all");
  }, [kindFilter, kinds]);

  useEffect(() => {
    if (categoryFilter === "all" || categories.includes(categoryFilter)) return;
    setCategoryFilter("all");
  }, [categoryFilter, categories]);

  const filteredProblems = useMemo(() => {
    return enhancedProblems.filter((problem) => {
      const severity = readString(problem, "severity", "info").toLowerCase();
      const namespace = readString(problem, "namespace");
      const kind = readString(problem, "kind");
      const category = readString(problem, "category");
      if (severityFilter !== "all" && severity !== severityFilter) return false;
      if (namespaceFilter !== "*" && namespace !== namespaceFilter) return false;
      if (kindFilter !== "all" && kind !== kindFilter) return false;
      if (categoryFilter !== "all" && category !== categoryFilter) return false;
      return true;
    });
  }, [enhancedProblems, severityFilter, namespaceFilter, kindFilter, categoryFilter]);

  const currentSummary = useMemo(() => {
    if (!summary) return null;
    return {
      ...summary,
      total: enhancedProblems.length,
      critical: enhancedProblems.filter((item) => readString(item, "severity").toLowerCase() === "critical").length,
      warning: enhancedProblems.filter((item) => readString(item, "severity").toLowerCase() === "warning").length,
    };
  }, [summary, enhancedProblems]);
  const guidance = useMemo(() => summarizeGuidance(filteredProblems, t), [filteredProblems, t]);
  const priorityProblems = useMemo(() => filteredProblems.slice(0, 5), [filteredProblems]);

  if (!cluster) {
    return (
      <section className="placeholder-page">
        <h2>{t("nav.problems")}</h2>
        <p>{t("problems.openCluster")}</p>
      </section>
    );
  }

  return (
    <>
      <ErrorPanel error={localError} copyLabel={copyLabel} t={t} />
      <section className="diagnostic-bar" aria-label={t("nav.problems")}>
        <p>{t("diagnostics.problems.hint")}</p>
        {onOpenEvents ? (
          <button type="button" className="secondary-btn" onClick={onOpenEvents}>
            {t("nav.events")} →
          </button>
        ) : null}
      </section>
      <ProblemsSummaryBar summary={currentSummary} loading={loading} visibleCount={filteredProblems.length} t={t} />
      <ProblemsControls
        severityFilter={severityFilter}
        namespaceFilter={namespaceFilter}
        kindFilter={kindFilter}
        categoryFilter={categoryFilter}
        namespaces={namespaces}
        kinds={kinds}
        categories={categories}
        onSeverityChange={setSeverityFilter}
        onNamespaceChange={setNamespaceFilter}
        onKindChange={setKindFilter}
        onCategoryChange={setCategoryFilter}
        onReset={() => {
          setSeverityFilter("all");
          setNamespaceFilter("*");
          setKindFilter("all");
          setCategoryFilter("all");
        }}
        t={t}
      />
      {filteredProblems.length ? (
        <details className="diagnostic-details">
          <summary>{t("diagnostics.problems.details")}</summary>
          <PriorityProblems items={priorityProblems} copiedProblemId={copiedProblemId} onOpen={openProblem} onCopy={copyProblem} t={t} />
          <ProblemsGuidance items={guidance} t={t} />
        </details>
      ) : null}
      {!localError && !partialErrors.length && summary ? <ProblemsEmptyState loading={loading} total={enhancedProblems.length} t={t} /> : null}
      {partialErrors.length ? (
        <section className="problem-partial-warning">
          <strong>{t("problems.partial")}</strong>
          <span>
            {partialErrors.length} {t("problems.partialText")}
          </span>
          {partialErrors.slice(0, 3).map((item) => (
            <code key={`${item.resource ?? "unknown"}-${item.code}`}>
              {item.resource ?? "unknown"}: {item.code} - {item.message}
            </code>
          ))}
        </section>
      ) : null}
      <ResourceTable
        title={t("nav.problems")}
        rows={filteredProblems}
        columns={[
          { key: "severity", label: t("col.severity") },
          { key: "categoryLabel", label: t("problems.category") },
          { key: "kind", label: t("col.kind") },
          { key: "namespace", label: t("col.namespace") },
          { key: "name", label: t("col.name") },
          { key: "reason", label: t("col.reason"), keepVisibleWhenCompact: true },
          { key: "diagnosis", label: t("problems.diagnosis") },
          { key: "nextCheck", label: t("problems.nextCheck") },
          { key: "createdAt", label: t("col.age") },
        ]}
        loading={loading}
        onRefresh={refreshProblems}
        onOpen={openProblem}
        filterLabel={t("resources.filter")}
        refreshLabel={t("resources.refresh")}
        refreshActionLabels={refreshActionLabels(t)}
        labels={{
          total: t("resources.total"),
          deleteSelected: t("resources.deleteSelected"),
          rows: t("resources.rows"),
          of: t("resources.of"),
          pageSize: t("resources.pageSize"),
          first: t("pagination.first"),
          prev: t("pagination.prev"),
          next: t("pagination.next"),
          last: t("pagination.last"),
        }}
        stateKey="problems"
      />
    </>
  );
}
