/** Where replies go: the sending address cannot receive mail (Liz, 12-16). */
export const DEFAULT_REPLY_TO = "support@robbooker.com";

/** MEMBERS_REPLY_TO when it is one plain email address; otherwise support@robbooker.com (a bad value must never stop mail). */
export function memberReplyTo(): string {
  const configured = process.env.MEMBERS_REPLY_TO?.trim() ?? "";
  return /^[^\s@,<>"]+@[^\s@,<>"]+\.[^\s@,<>"]+$/.test(configured) ? configured : DEFAULT_REPLY_TO;
}
