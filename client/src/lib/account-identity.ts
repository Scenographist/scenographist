/**
 * How the signed-in account is named on screen (#355). The precedence is the
 * sidebar's: first and last name, then the email address, then a neutral
 * label. Names that are only spaces count as missing. A privileged account's
 * name and email arrive as null (worker/db/rows.ts redactPrivileged), so it
 * reads "Your account", never a guest or another person.
 */
export interface AccountNameFields {
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
}

const clean = (value: string | null | undefined) => (typeof value === "string" ? value.trim() : "");

export const MISSING_NAME_LABEL = "Your account";

export function accountDisplayName(user: AccountNameFields): string {
  const name = [clean(user.firstName), clean(user.lastName)].filter(Boolean).join(" ");
  return name || clean(user.email) || MISSING_NAME_LABEL;
}

export function accountInitials(user: AccountNameFields): string {
  const initials = `${clean(user.firstName)[0] ?? ""}${clean(user.lastName)[0] ?? ""}`;
  if (initials) return initials.toUpperCase();
  return clean(user.email)[0]?.toUpperCase() ?? "?";
}
