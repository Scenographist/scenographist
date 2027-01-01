/**
 * What a connection may be allowed to do beyond reading and editing scenes
 * (#1287, #1288). Each is off unless the owner of the account allows it: on the
 * consent page for a sign-in connection, or in Settings for a token.
 *
 * `scenes:read` and `scenes:write` stay the token's access level.
 */
export const EXTRA_SCOPES = [
  {
    id: "projects:write",
    label: "Start new projects and scenes",
    /** Makes something new, so a read-only connection cannot have it. */
    needsWrite: true,
  },
  {
    id: "export",
    label: "Make export packages and download them",
    needsWrite: false,
  },
  {
    id: "generate",
    label: "Propose new models that cost credits. You approve each one.",
    needsWrite: true,
  },
  {
    id: "render",
    label: "Propose still pictures that cost credits. Not available yet.",
    needsWrite: false,
  },
] as const;
export type ExtraScope = (typeof EXTRA_SCOPES)[number]["id"];
export const EXTRA_SCOPE_IDS = EXTRA_SCOPES.map((s) => s.id) as [ExtraScope, ...ExtraScope[]];
export const isExtraScope = (value: string): value is ExtraScope => (EXTRA_SCOPE_IDS as string[]).includes(value);

/** Known scopes only, in a fixed order, without those the access level rules out. */
export function extraScopes(asked: readonly string[], access: "read" | "write"): ExtraScope[] {
  return EXTRA_SCOPES.filter((s) => asked.includes(s.id) && (access === "write" || !s.needsWrite)).map((s) => s.id);
}
/** As stored on a token row. */
export const storedScopes = (value: string | null | undefined, access: "read" | "write") =>
  extraScopes((value ?? "").split(" "), access);
