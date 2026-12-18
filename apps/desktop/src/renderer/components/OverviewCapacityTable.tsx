import { type ReactNode, useMemo, useState } from "react";
import type { ClusterOverviewResponse } from "../types";

type Group = ClusterOverviewResponse["capacity"]["views"][number]["groups"][number];
type Amount = Group["cpu"];
type Metric = "cpu" | "memory" | "storage";
type Sort = Metric | "name" | "nodes";
const PREVIEW_ROWS = 6;
const METRICS = ["cpu", "memory", "storage"] as const;
const LABELS = { cpu: "CPU", memory: "RAM", storage: "overview.capacityDisk" };

export function capacityPercent(amount: Amount): number | undefined {
  if (amount.used === undefined || amount.allocatable === undefined || amount.allocatable <= 0) return undefined;
  const ratio = Math.max(0, (amount.used / amount.allocatable) * 100);
  return Number.isFinite(ratio) ? ratio : undefined;
}

function capacityTotal(groups: Group[], metric: Metric): Amount {
  let used = 0,
    allocatable = 0,
    measuredNodes = 0,
    hasUsed = Boolean(groups.length),
    hasTotal = hasUsed;
  for (const group of groups) {
    const amount = group[metric];
    hasUsed &&= amount.used !== undefined;
    hasTotal &&= amount.allocatable !== undefined;
    used += amount.used ?? 0;
    allocatable += amount.allocatable ?? 0;
    measuredNodes += amount.measuredNodes;
  }
  return { used: hasUsed ? used : undefined, allocatable: hasTotal ? allocatable : undefined, measuredNodes };
}

export function capacityRows(groups: Group[], query: string, sort: Sort, name: (value: string) => string): Group[] {
  const needle = query.trim().toLowerCase();
  return groups
    .filter((g) => !needle || g.name.toLowerCase().includes(needle) || name(g.name).toLowerCase().includes(needle))
    .sort((a, b) => {
      if (sort === "nodes" && a.nodes !== b.nodes) return b.nodes - a.nodes;
      if (sort !== "name" && sort !== "nodes") {
        const x = capacityPercent(a[sort]) ?? -1,
          y = capacityPercent(b[sort]) ?? -1;
        if (x !== y) return y - x;
      }
      return name(a.name).localeCompare(name(b.name), undefined, { numeric: true });
    });
}

function metricName(metric: Metric, t: (key: string) => string) {
  return metric === "storage" ? t(LABELS.storage) : LABELS[metric];
}

export function OverviewCapacityTable({
  groups,
  name,
  format,
  renderDetails,
  t,
}: {
  groups: Group[];
  name: (value: string) => string;
  format: (metric: Metric, value?: number) => string;
  renderDetails: (group: Group) => ReactNode;
  t: (key: string) => string;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("cpu");
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState("");
  const sorted = useMemo(() => capacityRows(groups, query, sort, name), [groups, query, sort, name]);
  const rows = expanded ? sorted : sorted.slice(0, PREVIEW_ROWS);
  const shownSelected = rows.find((row) => row.id === selected);
  const totalNodes = groups.reduce((total, group) => total + group.nodes, 0);
  return (
    <>
      <div className="overview-capacity-totals">
        {METRICS.map((metric) => {
          const amount = capacityTotal(groups, metric);
          const percent = capacityPercent(amount);
          return (
            <div key={metric}>
              <strong>{metricName(metric, t)}</strong>
              <span>{percent === undefined ? `${t("overview.capacityMetrics")} ${amount.measuredNodes}/${totalNodes}` : `${format(metric, amount.used)} / ${format(metric, amount.allocatable)}`}</span>
            </div>
          );
        })}
      </div>
      <div className="overview-capacity-tools">
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("overview.capacitySearch")} aria-label={t("overview.capacitySearch")} />
        <label>
          {t("overview.capacitySort")}{" "}
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="cpu">CPU ↓</option>
            <option value="memory">RAM ↓</option>
            <option value="storage">{metricName("storage", t)} ↓</option>
            <option value="nodes">{t("overview.nodes")} ↓</option>
            <option value="name">{t("overview.capacityGroup")} A–Z</option>
          </select>
        </label>
      </div>
      {rows.length ? (
        <div className="overview-capacity-table-wrap">
          <table className="overview-capacity-table">
            <thead>
              <tr>
                <th scope="col">{t("overview.capacityGroup")}</th>
                <th scope="col">{t("overview.nodes")}</th>
                {METRICS.map((metric) => (
                  <th scope="col" key={metric}>
                    {metricName(metric, t)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className={selected === row.id ? "is-selected" : ""}>
                  <th scope="row">
                    <button type="button" aria-expanded={selected === row.id} onClick={() => setSelected(selected === row.id ? "" : row.id)} title={name(row.name)}>
                      {name(row.name)} <span aria-hidden="true">›</span>
                    </button>
                  </th>
                  <td className={row.readyNodes < row.nodes ? "is-pressure" : ""}>
                    {row.readyNodes}/{row.nodes}
                  </td>
                  {METRICS.map((metric) => {
                    const amount = row[metric];
                    const percent = capacityPercent(amount);
                    return (
                      <td
                        key={metric}
                        title={
                          percent === undefined ? `${t("overview.capacityMetrics")} ${amount.measuredNodes}/${row.nodes}` : `${format(metric, amount.used)} / ${format(metric, amount.allocatable)}`
                        }
                      >
                        {percent === undefined ? (
                          <span className="muted">{t("overview.capacityNoMetrics")}</span>
                        ) : (
                          <span className={`overview-capacity-meter is-${metric}${percent >= 80 ? " is-pressure" : ""}`}>
                            <progress max={100} value={Math.min(100, percent)} aria-label={`${name(row.name)} ${metricName(metric, t)}`} />
                            <b>{Math.round(percent)}%</b>
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="overview-capacity-empty">{t("overview.capacityNoMatch")}</p>
      )}
      <footer className="overview-capacity-footer">
        <span>{t("overview.capacityShown").replace("{shown}", String(rows.length)).replace("{total}", String(sorted.length))}</span>
        {sorted.length > PREVIEW_ROWS ? (
          <button type="button" className="secondary-btn" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? t("overview.capacityShowLess") : t("overview.capacityShowAll").replace("{count}", String(sorted.length))}
          </button>
        ) : null}
      </footer>
      {shownSelected ? (
        <section className="overview-capacity-group" aria-label={name(shownSelected.name)}>
          <header>
            <strong>{name(shownSelected.name)}</strong>
            <span>
              {shownSelected.readyNodes}/{shownSelected.nodes} {t("overview.capacityNodes")}
            </span>
          </header>
          {renderDetails(shownSelected)}
        </section>
      ) : null}
    </>
  );
}

export function capacityAttention(groups: Group[]) {
  return groups
    .flatMap((group) =>
      METRICS.flatMap((metric) => {
        const percent = capacityPercent(group[metric]);
        return percent !== undefined && percent >= 80 ? [{ group, metric, percent }] : [];
      }),
    )
    .sort((a, b) => b.percent - a.percent);
}
