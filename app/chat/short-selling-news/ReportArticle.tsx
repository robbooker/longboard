import {
  extractShortSellingReportTickers,
  type ReportSection,
  type ShortSellingReport,
} from "@/lib/shortSellingNews/parse";
import CopyStocksButton from "./CopyStocksButton";
import styles from "./shortSellingNews.module.css";

function countStripLabel(section: ReportSection): string {
  const n = section.items.length;
  switch (section.id) {
    case "new":
      return n === 1 ? "New short report" : "New short reports";
    case "followups":
      return n === 1 ? "Follow-up or response" : "Follow-ups and responses";
    case "rules":
      return n === 1 ? "Rule or market change" : "Rule and market changes";
    case "exits":
      return n === 1 ? "Executive exit" : "Executive exits";
    case "look":
      return n === 1 ? "Item worth a look" : "Worth a look";
    default:
      return section.title;
  }
}

export function cardCountsLine(report: ShortSellingReport): string {
  const parts: string[] = [];
  for (const section of report.sections) {
    const n = section.items.length;
    if (n === 0) continue;
    switch (section.id) {
      case "new":
        parts.push(n === 1 ? "1 new report" : `${n} new reports`);
        break;
      case "followups":
        parts.push(n === 1 ? "1 follow-up" : `${n} follow-ups`);
        break;
      case "rules":
        parts.push(n === 1 ? "1 rule and market change" : `${n} rule and market changes`);
        break;
      case "exits":
        parts.push(n === 1 ? "1 exit" : `${n} exits`);
        break;
      case "look":
        parts.push(n === 1 ? "1 worth a look" : `${n} worth a look`);
        break;
      default:
        parts.push(`${n} ${section.title.toLowerCase()}`);
        break;
    }
  }
  return parts.join(", ");
}

export function splitDateLabel(dateLabel: string): { weekday: string; monthDayYear: string; monthDay: string } {
  const comma = dateLabel.indexOf(",");
  if (comma < 0) return { weekday: "", monthDayYear: dateLabel, monthDay: dateLabel };
  const weekday = dateLabel.slice(0, comma).trim();
  const monthDayYear = dateLabel.slice(comma + 1).trim();
  const yearComma = monthDayYear.lastIndexOf(",");
  const monthDay = yearComma > 0 ? monthDayYear.slice(0, yearComma).trim() : monthDayYear;
  return { weekday, monthDayYear, monthDay };
}

export default function ReportArticle({
  report,
  isLatest = false,
  headingLevel = "h2",
}: {
  report: ShortSellingReport;
  isLatest?: boolean;
  headingLevel?: "h1" | "h2";
}) {
  const stripSections = report.sections.slice(0, 4);
  const tickersText = extractShortSellingReportTickers(report).join(", ");
  const HeadlineTag = headingLevel;
  const SectionHeadingTag = headingLevel === "h1" ? "h2" : "h3";

  return (
    <article className={styles.article}>
      <div className={styles.metaRow}>
        {isLatest && <span className={styles.latestBadge}>Latest report</span>}
        <span>{report.dateLabel}</span>
        <span className={styles.metaEdition}>{report.edition}</span>
      </div>

      <HeadlineTag className={styles.headline}>{report.headline}</HeadlineTag>

      {report.summary ? <p className={styles.summary}>{report.summary}</p> : null}

      {report.notes.length > 0 ? (
        <div className={styles.notes}>
          {report.notes.map((note, idx) => (
            <p key={idx} className={styles.noteLine}>
              {note}
            </p>
          ))}
        </div>
      ) : null}

      {tickersText ? (
        <div className={styles.stocksBar} data-ssn-stocks>
          <div className={styles.stocksLine}>
            <span className={styles.stocksLabel}>Stocks mentioned</span>
            <span className={styles.stocksList} data-ssn-stocks-list>
              {tickersText}
            </span>
          </div>
          <CopyStocksButton text={tickersText} className={styles.stocksCopy} />
        </div>
      ) : null}

      {stripSections.length > 0 ? (
        <nav
          aria-label="In this report"
          className={styles.countsNav}
          data-count={stripSections.length}
        >
          {stripSections.map((section) => (
            <a key={section.id} href={`#${section.id}`} className={styles.countTile}>
              <span className={styles.countNumber}>{section.items.length}</span>
              <span className={styles.countLabel}>{countStripLabel(section)}</span>
            </a>
          ))}
        </nav>
      ) : null}

      {report.sections.map((section, idx) => {
        const number = String(idx + 1).padStart(2, "0");
        const isExits = section.id === "exits";
        const isLook = section.id === "look";

        return (
          <section
            key={section.id}
            id={section.id}
            className={idx === 0 ? `${styles.section} ${styles.sectionFirst}` : styles.section}
          >
            <div className={styles.sectionHeader}>
              <span className={styles.sectionNum}>{number}</span>
              <SectionHeadingTag className={styles.sectionTitle}>{section.title}</SectionHeadingTag>
            </div>

            {isExits ? (
              <div className={styles.exitsGrid}>
                {section.items.map((item, itemIdx) => (
                  <div key={itemIdx} className={styles.exitRow}>
                    {item.label ? <div className={styles.exitLabel}>{item.label}</div> : null}
                    <div className={styles.exitBody}>
                      {item.firm ? <div className={styles.itemFirm}>{item.firm}</div> : null}
                      {item.text ? <p className={styles.exitText}>{item.text}</p> : null}
                      {item.links.length > 0 ? (
                        <div className={styles.itemLinks}>
                          {item.links.map((link) => (
                            <a
                              key={link.url}
                              href={link.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className={styles.itemLink}
                            >
                              Read more at {link.site}
                            </a>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              section.items.map((item, itemIdx) => {
                const hasLinks = item.links.length > 0;
                const hasLeft = Boolean(item.label || item.sub);
                return (
                  <div
                    key={itemIdx}
                    className={hasLinks ? styles.itemRow : `${styles.itemRow} ${styles.itemRowNoLinks}`}
                  >
                    {hasLeft ? (
                      <div className={styles.itemLabelCol}>
                        {item.label ? (
                          <div className={isLook ? styles.itemLabelInk : styles.itemLabel}>
                            {item.label}
                          </div>
                        ) : null}
                        {item.sub ? <div className={styles.itemSub}>{item.sub}</div> : null}
                      </div>
                    ) : null}
                    <div className={styles.itemBodyCol}>
                      {item.firm ? <div className={styles.itemFirm}>{item.firm}</div> : null}
                      {item.text ? <p className={styles.itemText}>{item.text}</p> : null}
                      {hasLinks ? (
                        <div className={styles.itemLinks}>
                          {item.links.map((link) => (
                            <a
                              key={link.url}
                              href={link.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className={styles.itemLink}
                            >
                              Read more at {link.site}
                            </a>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              })
            )}
          </section>
        );
      })}
    </article>
  );
}
