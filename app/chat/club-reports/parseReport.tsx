import { Fragment, type ReactNode } from "react";
import { Calculator, Chart, Contents, type ChartData, type ReportData } from "./Interactive";
import s from "./Report.module.css";

function inline(text: string): ReactNode {
  return text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]*\)|\[\d+\])/g).map((part, i) => {
    if (i % 2 === 0) return part;
    if (part.startsWith("**")) return <strong key={i}>{inline(part.slice(2, -2))}</strong>;
    if (part.startsWith("*")) return <em key={i}>{inline(part.slice(1, -1))}</em>;
    const link = part.match(/^\[(.+)\]\((.*)\)$/);
    if (link)
      return /^https:\/\//i.test(link[2]) ? (
        <a key={i} href={link[2]} target="_blank" rel="noopener noreferrer">
          {link[1]}
        </a>
      ) : (
        link[1]
      );
    return (
      <sup key={i}>
        <a href={"#source-" + part.slice(1, -1)}>{part}</a>
      </sup>
    );
  });
}

function Structure() {
  return (
    <figure className={s.card} id="structure">
      <div className={s.root}>Tiny Ltd., the public company</div>
      <div className={s.branches}>
        <div>
          <section>
            <strong>Businesses Tiny holds directly</strong>
            <ul>
              {[
                "MetaLab",
                "Serato (66%)",
                "WeCommerce",
                "Creative Market",
                "Dribbble (74.5%)",
                "MediaNet",
              ].map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
          </section>
        </div>
        <div>
          <section>
            <strong>Tiny Fund I, a private fund. Tiny Ltd. owns 21.41% as a limited partner</strong>
            <ul>
              {[
                "Letterboxd (60%)",
                "AeroPress (93.8%)",
                "BeFunky (85%)",
                "Wholesale Pet (100%)",
                "Mateina (43.6%)",
              ].map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
            Percentages are the fund&apos;s stake in each company.
          </section>
          <section>
            The fund&apos;s general partner earns a cut of the profits. Tiny Ltd. owns half of the company
            above it; Andrew Wilkinson&apos;s firm, Wilkinson Ventures, controls the other half and has waived
            its share to date.
          </section>
        </div>
      </div>
      <figcaption>{inline("Sources [7], [13], [14]")}</figcaption>
    </figure>
  );
}

function table(lines: string[]) {
  const [head, align, ...body] = lines.map((line) =>
    line
      .slice(1, -1)
      .split("|")
      .map((value) => value.trim()),
  );
  function row(values: string[], Cell: "td" | "th") {
    return values.map((value, i) => (
      <Cell key={i} style={{ textAlign: align[i].endsWith(":") ? "right" : "left" }}>
        {inline(value)}
      </Cell>
    ));
  }
  return (
    <div className={s.scroll} data-wide={head.length > 3} tabIndex={head.length > 3 ? 0 : undefined}>
      <table>
        <thead>
          <tr>{row(head, "th")}</tr>
        </thead>
        <tbody>
          {body.map((values, i) => (
            <tr key={i}>{row(values, "td")}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function blocks(body: string, data: ReportData, sources: boolean): ReactNode {
  const linesFromGlossary = body.match(/\[\[glossary\]\]([\s\S]*?)\[\[\/glossary\]\]/)?.[1] ?? "";
  if (linesFromGlossary) body = body.replace(linesFromGlossary + "[[/glossary]]", "");
  return body
    .trim()
    .split(/\n\n+/)
    .map((block, i) => {
      const lines = block.split("\n");
      function render() {
        if (block === "[[glossary]]")
          return (
            <details>
              <summary>Words worth knowing</summary>
              {blocks(linesFromGlossary, data, false)}
            </details>
          );
        if (block === "[[structure]]") return <Structure />;
        if (block === "[[calculator]]")
          return (
            <Calculator
              config={data.calculator}
              copy={{
                title: "Try it yourself",
                proceeds: "Letterboxd money reaching Tiny",
                deductions: "Taxes, costs and other deductions",
                debt: "Net debt left",
                cash: "Net cash",
                multiple: "EV / adjusted EBITDA",
                amount: "Amount per share",
                share: "Share of today's market value",
                note: "A what-if, not a forecast. It assumes the share price and earnings do not change.",
              }}
            />
          );
        const name = block.match(/^\[\[chart:(\w+)\]\]$/)?.[1];
        if (name) return <Chart name={name} chart={data[name] as ChartData} />;
        if (block.startsWith("|")) return table(lines);
        if (block.startsWith("### ")) return <h3>{inline(block.slice(4))}</h3>;
        if (block.startsWith("> ")) return <blockquote>{inline(block.slice(2))}</blockquote>;
        if (block.startsWith("- "))
          return (
            <ul>
              {lines.map((line, j) => (
                <li key={j}>{inline(line.slice(2))}</li>
              ))}
            </ul>
          );
        if (/^\d+\. /.test(block))
          return (
            <ol>
              {lines.map((line) => {
                const [n, ...rest] = line.split(". ");
                return (
                  <li key={n} id={sources ? "source-" + n : undefined}>
                    {inline(rest.join(". "))}
                  </li>
                );
              })}
            </ol>
          );
        return <p>{inline(block)}</p>;
      }
      return <Fragment key={i}>{render()}</Fragment>;
    });
}

export function parseReport(markdown: string, data: ReportData) {
  const [title, subtitle, ...parts] = markdown.trim().split(/^## /m);
  const [sub, byline] = subtitle.trim().split("\n\n");
  const sections = parts.map((part, i) => {
    const [label, ...body] = part.split("\n");
    return {
      id: "section-" + i,
      label,
      body: body.join("\n"),
      sources: label === "Source notes and references",
    };
  });
  const words = markdown
    .replace(/\[\[.*?\]\]|\]\(https:.*?\)|\[\d+\]/g, " ")
    .split(/\s+/)
    .filter((w) => /[a-z0-9]/i.test(w)).length;
  return (
    <main className={s.page}>
      <header>
        <div className={s.crumbs}>
          <a href="/chat?room=club">Booker Stock Club</a> / Reports
        </div>
        <h1>{title.slice(2).trim()}</h1>
        <div className={s.subtitle}>{sub}</div>
        <div className={s.byline}>
          {inline(byline)} · {Math.ceil(words / 220)} min read
        </div>
        <div className={s.tiles}>
          {data.tiles.map(([value, label]) => (
            <div key={label}>
              <strong>{value}</strong>
              {label}
            </div>
          ))}
        </div>
      </header>
      <div className={s.layout}>
        <Contents sections={sections.map(({ id, label }) => ({ id, label }))} />
        <article>
          {sections.map(({ id, label, body, sources }) => (
            <section key={id} className={sources ? s.sources : undefined}>
              <h2 id={id}>{label}</h2>
              {blocks(body, data, sources)}
            </section>
          ))}
        </article>
      </div>
    </main>
  );
}
