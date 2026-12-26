/** What an operator can pause without a release (#1329). */
export const SWITCHES = {
  generation: "Generation",
  sign_ups: "New accounts",
  checkout: "Checkout",
  changes: "Saving changes",
} as const;
export type SwitchName = keyof typeof SWITCHES;
/** One generator: "generation.<provider>". It is paused when either it or "generation" is. */
export type SwitchId = SwitchName | `generation.${string}`;
export const SWITCH_REASON_MAX = 200;
export const SWITCH_PLANS = ["concept", "studio", "production"] as const;
/** There is no account yet when someone signs up, and a read-only service is read-only for all. */
export const EVERYONE_ONLY: readonly string[] = ["sign_ups", "changes"];

export interface ServiceSwitch {
  name: string;
  /** "all", "plan:<plan>" or "account:<user id>". The last named one that has a row applies. */
  scope: string;
  paused: boolean;
  /** Shown to whoever is refused. */
  reason: string | null;
  changedAt: string;
  changedBy: string;
}
