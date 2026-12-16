import styles from "./tv.module.css";
import { TV_CHAT_ORIGIN } from "@/lib/tv/host";

/** TV_AUDIENCE=members and this visitor is not a signed-in member: a sign-in prompt, nothing else. */
export default function TvGate({ signedIn }: { signedIn: boolean }) {
  return (
    <div className={`${styles.tvPage} tv-page`}>
      <main className={styles.gate}>
        <div>
          <p className={styles.kicker}>Rob Booker TV</p>
          <h1 className={styles.h1}>{signedIn ? "For Rob Booker members" : "Sign in to watch"}</h1>
          <p>
            {signedIn
              ? "Your account doesn’t include Rob Booker TV yet."
              : "Rob Booker TV is for members. Sign in with your Rob Booker chat account, then come back here."}
          </p>
          {signedIn ? null : (
            <a className={styles.b1} href={`${TV_CHAT_ORIGIN}/chat/login`}>
              Sign in
            </a>
          )}
        </div>
      </main>
    </div>
  );
}
