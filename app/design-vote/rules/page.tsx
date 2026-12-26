import type { Metadata } from "next";
import Link from "next/link";
import { DESIGN_VOTE_RULES, DESIGN_VOTE_RULES_TITLE } from "@/content/designVoteRules";
import { designVoteFlags } from "@/lib/designVote/flags";
import styles from "@/components/designVote/designVote.module.css";
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Giveaway rules - Rob Booker", robots: { index: false, follow: false } };

// The giveaway rules, from content/designVoteRules.ts. Says "Draft" until the rules are marked final.
export default function DesignVoteRulesPage() {
  const final = designVoteFlags().rulesFinal;
  return (
    <main className={styles.page}>
      <div className={styles.column}>
        {!final && (
          <p className={styles.draft} data-rules-draft>
            Draft. These rules are not final yet.
          </p>
        )}
        <h1 className={styles.title}>{DESIGN_VOTE_RULES_TITLE}</h1>
        {DESIGN_VOTE_RULES.map((section) => (
          <section key={section.title} className={styles.rule}>
            <h2>{section.title}</h2>
            {section.paragraphs.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
          </section>
        ))}
        <p>
          <Link href="/design-vote" className={styles.link}>
            Back to the vote
          </Link>
        </p>
      </div>
    </main>
  );
}
