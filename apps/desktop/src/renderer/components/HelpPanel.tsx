import { Search } from "lucide-react";
import { useEffect, useState } from "react";

const keys = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `help.${prefix}.${index + 1}`);
const topics = [
  { id: "connect", lines: [...keys("quickStart", 4), "help.quickStart.5", "help.connection.1", "help.connection.2", "help.connection.3", "help.connection.4", "help.connection.5"] },
  { id: "issues", lines: ["help.tasks.issues.now", "help.tasks.issues.events", "help.tasks.issues.filters"] },
  { id: "logs", lines: ["help.tasks.logs.find", "help.tasks.logs.window", ...keys("terminal", 5)] },
  { id: "yaml", lines: ["help.tasks.yaml.open", "help.tasks.yaml.preview", ...keys("actions", 4)] },
  { id: "reference", lines: [...keys("drawer", 6), "help.drawer.7", ...keys("sections", 5), "help.sections.6", "help.sections.7", ...keys("portable", 4)] },
];
const troubleshooting = ["connection", "visibility", "diagnostics"] as const;

function searchText(value: string) {
  return value.toLocaleLowerCase().replace(/ё/g, "е").normalize("NFKC");
}

export function HelpPanel({ t, onOpenAbout }: { t: (key: string) => string; onOpenAbout?: () => void }) {
  const [appVersion, setAppVersion] = useState("—");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [faq, setFaq] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    window.kubedeck
      .getDesktopInfo()
      .then((info) => {
        if (active) setAppVersion(info.appVersion || "—");
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const terms = searchText(query.trim()).split(/\s+/).filter(Boolean);
  const searching = terms.length > 0;
  const matches = (lines: string[]) => {
    const value = searchText(lines.map(t).join(" "));
    return terms.every((word) => value.includes(word));
  };
  const visibleTopics = topics.filter(({ id, lines }) => matches([`help.tasks.${id}.title`, `help.tasks.${id}.description`, ...lines]));
  const visibleFaq = troubleshooting.filter((id) => matches([`help.faq.${id}.title`, `help.faq.${id}.answer`]));

  return (
    <section className="help-panel deck-support-page">
      <header className="support-hero">
        <span className="support-kicker">
          {t("help.badge")}
          {appVersion === "—" ? "" : ` · v${appVersion}`}
        </span>
        <h2>{t("help.title")}</h2>
        <p>{t("help.tasks.description")}</p>
        <label className="help-search">
          <Search size={17} aria-hidden="true" />
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("help.searchHint")} aria-label={t("help.searchLabel")} />
        </label>
      </header>
      {visibleTopics.length ? (
        <section className="help-grid support-help-grid" aria-label={t("help.quickStart")}>
          {visibleTopics.map(({ id, lines }, index) => {
            const open = searching || expanded === id;
            return (
              <article className={id === "reference" ? "help-card help-guide-reference" : "help-card"} key={id}>
                {id !== "reference" ? (
                  <span className="help-guide-number" aria-hidden="true">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                ) : null}
                <h3>{t(`help.tasks.${id}.title`)}</h3>
                <p>{t(`help.tasks.${id}.description`)}</p>
                {!searching ? (
                  <button type="button" className="help-text-button" aria-expanded={open} aria-controls={`help-topic-${id}`} onClick={() => setExpanded(open ? null : id)}>
                    {t(open ? "help.collapseTopic" : "help.openTopic")}
                  </button>
                ) : null}
                {open ? (
                  <ul id={`help-topic-${id}`} className="help-guide-steps">
                    {lines.map((key) => (
                      <li key={key}>{t(key)}</li>
                    ))}
                  </ul>
                ) : null}
              </article>
            );
          })}
        </section>
      ) : null}
      {visibleFaq.length ? (
        <section className="help-card support-help-faq">
          <h3>{t("help.faq.title")}</h3>
          {visibleFaq.map((id) => {
            const open = searching || faq === id;
            return (
              <div className="help-faq-item" key={id}>
                {!searching ? (
                  <button type="button" className="help-text-button" aria-expanded={open} aria-controls={`help-faq-${id}`} onClick={() => setFaq(open ? null : id)}>
                    {t(`help.faq.${id}.title`)}
                  </button>
                ) : (
                  <h4>{t(`help.faq.${id}.title`)}</h4>
                )}
                {open ? <p id={`help-faq-${id}`}>{t(`help.faq.${id}.answer`)}</p> : null}
              </div>
            );
          })}
          {onOpenAbout ? (
            <button type="button" className="secondary-btn" onClick={onOpenAbout}>
              {t("help.faq.openAbout")}
            </button>
          ) : null}
        </section>
      ) : null}
      {searching && !visibleTopics.length && !visibleFaq.length ? (
        <p className="help-card" role="status">
          {t("help.searchEmpty")}
        </p>
      ) : null}
    </section>
  );
}
