import { entries, opening, policy, released, review, weekly } from "@/content/securityChecks";

export function canReadSecurityChecks(admin: boolean) {
  return admin || released;
}

export function securityChecksFor(admin: boolean) {
  if (!canReadSecurityChecks(admin)) return null;
  return { opening, policy, weekly, review, entries: entries.filter(entry => admin || entry.released) };
}

export type SecurityChecksData = NonNullable<ReturnType<typeof securityChecksFor>>;
