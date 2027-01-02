import { horizons, type Stats } from "@/lib/pairs/stats";
import { num, side, type Pair } from "./display";
import Charts from "./Charts";
import s from "./pairs.module.css";

const pct = (v: number | null) => (v === null ? "—" : num(v * 100) + "%");
function Facts({ items }: { items: Record<string, string | number | null> }) {
  return (
    <dl>
      {Object.entries(items).map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
export default function Detail({ pair: p, t }: { pair: Pair; t: Stats }) {
  return (
    <article>
      <h2>
        <span className={s.a}>{p.first}</span> / <span className={s.b}>{p.second}</span>
      </h2>
      {p.group === "Mixed" && (p.a.startsWith("X:") || p.b.startsWith("X:")) && (
        <p>Stocks and crypto close at different times of day, so past results are approximate.</p>
      )}
      <Charts pair={p} t={t} />
      <section>
        <h3>Today</h3>
        <p>{side(p, t)}</p>
        <Facts
          items={{
            "How stretched": num(t.stretch),
            "Days beyond 1.5 on this side": t.streak,
            "Approximate ratio change back to zero": pct(t.reset),
            "Slope used today": num(t.slope, 4),
            "Price ratio, first divided by second": t.ratio.toPrecision(5),
            "One-year low": t.low.toPrecision(5),
            "One-year high": t.high.toPrecision(5),
            "Way from low to high": pct(t.position),
            "Days for the gap to shrink by half": t.halfLife === null ? "Not measurable" : num(t.halfLife, 1),
          }}
        />
        <p>
          Zero is the usual gap over the prior 60 days. The estimate holds the second price steady. The slope
          describes how the first price tended to change when the second changed by 1%.
        </p>
      </section>
      <section>
        <h3>How closely they move together</h3>
        <p>
          +1 means they moved together, 0 means no clear link and −1 means they moved in opposite directions.
        </p>
        <Facts
          items={{
            "Whole period": num(t.correlation),
            "Last 60 days": num(t.recent),
            "Last 250 days": num(t.annual),
            "Lowest over 60 days": num(t.min),
            "Highest over 60 days": num(t.max),
            "Same direction over 250 days": pct(t.agreement),
            "Biggest daily difference in the past year (percentage points)": num(t.gap.size * 100),
            "Date of biggest difference": t.gap.date,
          }}
        />
      </section>
      <section>
        <h3>When they drifted apart before</h3>
        <p>
          A case starts when stretch crosses above +2 or below −2. The next 20 shared days are skipped for new
          cases. Coming back means getting within 0.5 of zero in those 20 days.
        </p>
        <Facts
          items={{
            "Past cases": t.cases.length,
            "Came back": t.back + " of " + t.completed,
            "Still open": t.cases.length - t.completed,
            "Usual days to come back (median)": t.median,
            "Longest return in days": t.longest,
          }}
        />
        <h4>Results before costs</h4>
        <p>
          Each side counted equally. Results measured a narrowing gap using the relationship on the first day
          of each case. A dash means there weren’t enough prices.
        </p>
        <table>
          <thead>
            <tr>
              <th>After</th>
              <th>Average</th>
              <th>Best</th>
              <th>Worst</th>
            </tr>
          </thead>
          <tbody>
            {t.summary.map((r, i) => (
              <tr key={i}>
                <th>{horizons[i]} days</th>
                {[r?.average, r?.best, r?.worst].map((v, j) => (
                  <td key={j}>{pct(v ?? null)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <h4>Past cases, before costs</h4>
        {t.cases.length ? (
          <div className={s.scroll}>
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Stretch</th>
                  <th>Back in</th>
                  {horizons.map((h) => (
                    <th key={h}>{h} days</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {t.cases
                  .slice()
                  .reverse()
                  .map((c) => (
                    <tr key={c.date}>
                      <th>{c.date}</th>
                      <td>{num(c.stretch)}</td>
                      <td>{c.pending ? "Still open" : c.back ? c.back + " days" : "Not within 20 days"}</td>
                      {c.results.map((v, j) => (
                        <td key={j}>{pct(v)}</td>
                      ))}
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>No past cases.</p>
        )}
      </section>
      <section>
        <h3>Each one on its own</h3>
        <table>
          <thead>
            <tr>
              <th>Change</th>
              <th className={s.a}>{p.first}</th>
              <th className={s.b}>{p.second}</th>
            </tr>
          </thead>
          <tbody>
            {["1 day", "5 days", "1 month", "3 months", "1 year", "Daily swings at a yearly rate"].map(
              (label, i) => (
                <tr key={label}>
                  <th>{label}</th>
                  {t.legs.map((l, j) => (
                    <td key={j}>{pct(i === 5 ? l.volatility : l.changes[i])}</td>
                  ))}
                </tr>
              ),
            )}
          </tbody>
        </table>
      </section>
    </article>
  );
}
