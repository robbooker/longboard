// Send a TEST copy of a member welcome email (Liz's Email 01, 02 or 03) to one address, for review on
// desktop and phone. Run by hand only. Nothing in the database is read or written; the sign-in link
// is fake and goes nowhere.
//
//   node --env-file-if-exists=.env.local --import tsx scripts/members/send-welcome-test.ts <to> [club|club-ps|inner-circle|upgrade] [club|longboard] [first name]
//
//   version  club (default): $1 club only, Email 01. club-ps: Email 01 with the Inner Circle P.S.
//            inner-circle: club + Inner Circle, Email 02. upgrade: the Inner Circle upgrade, Email 03.
//   kind     club (default): the one-tap link version. longboard: "sign in with your Rob Booker account".
//   name     default "Liz"; pass "" to see the "Hi there," fallback.
//
// Needs RESEND_API_KEY and MEMBERS_FROM_EMAIL (from .env.local when present). The subject starts
// with "[TEST] ".
import { longboardSignInLink, resendMailer, upgradeEmail, welcomeEmail, type WelcomeKind } from "@/lib/members/welcome";

async function main() {
  const [to, version = "club", kindArg = "club", nameArg] = process.argv.slice(2);
  if (!to || !/^[^@\s]+@[^@\s]+$/.test(to)) throw new Error("usage: send-welcome-test.ts <to> [club|club-ps|inner-circle|upgrade] [club|longboard] [first name]");
  if (!["club", "club-ps", "inner-circle", "upgrade"].includes(version)) throw new Error("version must be club, club-ps, inner-circle or upgrade");
  if (kindArg !== "club" && kindArg !== "longboard") throw new Error("kind must be club or longboard");
  const kind: WelcomeKind = kindArg;
  const name = nameArg ?? "Liz";
  const link = kind === "club" ? "https://chat.robbooker.com/join/club/welcome?t=TEST-LINK-not-a-real-sign-in-link" : longboardSignInLink();
  const mail =
    version === "upgrade"
      ? upgradeEmail(kind, link, name || null)
      : welcomeEmail(kind, link, name || null, version === "inner-circle" ? "inner-circle" : "club", { ps: version === "club-ps" });
  const sent = await resendMailer({ ...mail, to, subject: `[TEST] ${mail.subject}`, tag: `${mail.tag}-test` });
  if (!sent.ok) throw new Error(`not sent: ${sent.error ?? "failed"}`);
  console.log(`sent: ${version} / ${kind} -> ${to}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
