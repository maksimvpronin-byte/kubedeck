import { ChevronDown, ChevronRight, Star, X } from "lucide-react";
import { type MouseEvent as ReactMouseEvent, type ReactNode, useEffect, useState } from "react";
import { brandIcon as Database, resourceLabel, resourceTree, sectionForResource, sections } from "../navigation";
import type { Section } from "../types";
import type { CrdGroup } from "../utils/kubeResources";
import { readResourceFavorites, saveResourceFavorites } from "../utils/resourceFavorites";

interface Props {
  section: Section;
  resourceTab: string;
  expandedSections: Set<string>;
  expandedCrdGroups: Set<string>;
  crdGroups: CrdGroup[];
  t: (key: string) => string;
  onResizeStart: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onSelectSection: (section: Section) => void;
  onToggleSection: (section: Section) => void;
  onToggleCrdGroup: (group: string) => void;
  onSelectResource: (section: Section, resource: string) => void;
  // The active cluster's name and menu; the product name when there is none.
  clusterHeader?: ReactNode;
}

// The resource tree: one group per section, with the CRDs of a cluster grouped
// by API group underneath their own.
export function AppSidebar({
  section,
  resourceTab,
  expandedSections,
  expandedCrdGroups,
  crdGroups,
  t,
  onResizeStart,
  onSelectSection,
  onToggleSection,
  onToggleCrdGroup,
  onSelectResource,
  clusterHeader,
}: Props) {
  const [favorites, setFavorites] = useState(readResourceFavorites);
  useEffect(() => saveResourceFavorites(favorites), [favorites]);
  const customLabels = new Map(crdGroups.flatMap((group) => group.items.map((item) => [item.resource, item.kind || item.plural] as const)));
  const getTarget = (resource: string) => {
    const target = sectionForResource(resource);
    return target === "crd" && resource !== "customresourcedefinitions" && !customLabels.has(resource) ? null : target;
  };
  const normalizeSection = section === "port-forwards" ? "network" : section;
  const canPinCurrent = getTarget(resourceTab) === normalizeSection;
  const currentPinned = canPinCurrent && favorites.includes(resourceTab);
  const toggleFavorite = (resource: string) => setFavorites((current) => (current.includes(resource) ? current.filter((item) => item !== resource) : [...current, resource]));

  return (
    <aside className="sidebar">
      <div className="sidebar-resize-handle" onMouseDown={onResizeStart} role="separator" aria-orientation="vertical" aria-label="Resize resource navigation" />
      {clusterHeader ?? (
        <div className="brand">
          <Database size={22} />
          <strong>KubeDeck</strong>
        </div>
      )}
      <nav>
        <section className="nav-favorites" aria-label={t("nav.favorites")}>
          <div className="nav-favorites-heading">
            <span title={t("nav.favorites.empty")}>{t("nav.favorites")}</span>
            {canPinCurrent ? (
              <button
                type="button"
                className="nav-favorite-toggle"
                onClick={() => toggleFavorite(resourceTab)}
                title={t("nav.favorites.pin")}
                aria-label={t("nav.favorites.pin")}
                aria-pressed={currentPinned}
              >
                <Star size={15} fill={currentPinned ? "currentColor" : "none"} />
              </button>
            ) : null}
          </div>
          {favorites.map((resource) => {
            const target = getTarget(resource);
            if (!target) return null;
            const label = customLabels.get(resource) ?? resourceLabel(resource, t);
            const active = canPinCurrent && resourceTab === resource;
            return (
              <div className="nav-favorite-row" key={resource}>
                <button type="button" className={active ? "active" : ""} aria-current={active ? "page" : undefined} onClick={() => onSelectResource(target, resource)}>
                  <span>{label}</span>
                </button>
                <button type="button" className="nav-favorite-toggle" onClick={() => toggleFavorite(resource)} title={t("nav.favorites.remove")} aria-label={`${t("nav.favorites.remove")}: ${label}`}>
                  <X size={14} />
                </button>
              </div>
            );
          })}
        </section>
        {sections.map((item) => {
          const Icon = item.icon;
          const children = resourceTree[item.id] ?? [];
          const expanded = expandedSections.has(item.id);
          return (
            <div className="nav-group" key={item.id}>
              <button
                className={section === item.id || (item.id === "network" && section === "port-forwards") ? "active" : ""}
                onClick={() => (children.length ? onToggleSection(item.id) : onSelectSection(item.id))}
                aria-expanded={children.length ? expanded : undefined}
              >
                <Icon size={17} />
                {t(item.label)}
                {children.length ? <span className="nav-expander">{expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span> : null}
              </button>
              {item.id === "crd" && expanded ? (
                <div className="nav-children">
                  <button className={section === "crd" && resourceTab === "customresourcedefinitions" ? "active child" : "child"} onClick={() => onSelectResource("crd", "customresourcedefinitions")}>
                    {t("crd.definitions")}
                  </button>
                  {crdGroups.map((group) => (
                    <div className="nav-subgroup" key={group.group}>
                      <button className="nav-subgroup-header" onClick={() => onToggleCrdGroup(group.group)} title={group.group}>
                        {expandedCrdGroups.has(group.group) ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        <span>{group.group}</span>
                      </button>
                      {expandedCrdGroups.has(group.group) ? (
                        <div className="nav-subgroup-items">
                          {group.items.map((crd) => (
                            <button
                              key={crd.resource}
                              className={section === "crd" && resourceTab === crd.resource ? "active child" : "child"}
                              onClick={() => onSelectResource("crd", crd.resource)}
                              title={`${crd.kind} (${crd.resource})`}
                            >
                              {crd.kind || crd.plural}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : children.length && expanded ? (
                <div className="nav-children">
                  {children.map((resource) => (
                    <button
                      key={`${item.id}-${resource}`}
                      className={(section === item.id || (item.id === "network" && section === "port-forwards")) && resourceTab === resource ? "active child" : "child"}
                      onClick={() => onSelectResource(item.id, resource)}
                    >
                      {resourceLabel(resource, t)}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </nav>
    </aside>
  );
}
