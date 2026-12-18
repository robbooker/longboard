import type { MembershipItem } from "@/lib/members/welcome";
import styles from "./JoinClub.module.css";

/**
 * The club's membership list on its web pages (welcome link page, /join/club), in the welcome
 * email's words: the club items, then for an Inner Circle member the Inner Circle items, or for a
 * club-only member a small link to the upgrade page.
 */
export default function MembershipItems({ items, innerCircle = null, upgradeHref = null }: { items: readonly MembershipItem[]; innerCircle?: readonly MembershipItem[] | null; upgradeHref?: string | null }) {
  const list = (entries: readonly MembershipItem[]) => (
    <ul className={styles.leadList}>
      {entries.map((item) => (
        <li key={item.title}>
          <strong>{item.title}</strong> {item.detail}
        </li>
      ))}
    </ul>
  );
  return (
    <>
      {list(items)}
      {innerCircle && innerCircle.length > 0 && (
        <>
          <p className={styles.lead}>And because you&rsquo;re in the Inner Circle, you also get:</p>
          {list(innerCircle)}
        </>
      )}
      {upgradeHref && (
        <p className={styles.lead}>
          <a href={upgradeHref} data-upgrade-link>
            Upgrade to the Inner Circle <span aria-hidden="true">&rarr;</span>
          </a>
        </p>
      )}
    </>
  );
}
