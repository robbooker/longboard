import Link from "next/link";
import styles from "./PayingMembers.module.css";

export default function MemberLinks() {
  return (
    <nav className={styles.links} aria-label="Member Management">
      <Link href="/admin/members">Look someone up</Link>
      <Link href="/admin/members/paying">Paying members</Link>
    </nav>
  );
}
