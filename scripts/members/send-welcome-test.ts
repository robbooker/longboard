// Send a TEST copy of a member welcome email (Liz's Email 01 or 02) to one address, for review on
// desktop and phone. Run by hand only. Nothing in the database is read or written; the sign-in link
// is fake and goes nowhere.
//
//   node --env-file-if-exists=.env.local --import tsx scripts/members/send-welcome-test.ts <to> [club|inner-circle] [club|longboard] [first name]
//
//   version  club (default): $1 club only, Email 01. inner-circle: club + Inner Circle, Email 02.
//   kind     club (default): the one-tap link version. longboard: "sign in with your Rob Booker account".
//   name     default "Liz"; pass "" to see the "Hi there," fallback.
//
// Needs RESEND_API_KEY and MEMBERS_FROM_EMAIL (from .env.local when present). The subject starts
// with "[TEST] ".
import { longboardSignInLink, resendMailer, welcomeEmail, type WelcomeKind, type WelcomeVersion } from "@/lib/members/welcome";

async function main() {
  const [to, versionArg = "club", kindArg = "club", nameArg] = process.argv.slice(2);
  if (!to || !/^[^@\s]+@[^@\s]+$/.test(to)) throw new Error("usage: send-welcome-test.ts <to> [club|inner-circle] [club|longboard] [first name]");
  if (versionArg !== "club" && versionArg !== "inner-circle") throw new Error("version must be club or inner-circle");
  if (kindArg !== "club" && kindArg !== "longboard") throw new Error("kind must be club or longboard");
  const version: WelcomeVersion = versionArg;
  const kind: WelcomeKind = kindArg;
  const name = nameArg ?? "Liz";
  const link = kind === "club" ? "https://chat.robbooker.com/join/club/welcome?t=TEST-LINK-not-a-real-sign-in-link" : longboardSignInLink();
  const mail = welcomeEmail(kind, link, name || null, version);
  const sent = await resendMailer({ ...mail, to, subject: `[TEST] ${mail.subject}`, tag: `${mail.tag}-test` });
  if (!sent.ok) throw new Error(`not sent: ${sent.error ?? "failed"}`);
  console.log(`sent: ${version} / ${kind} -> ${to}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
