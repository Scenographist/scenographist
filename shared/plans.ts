/**
 * What each plan includes (#1081, #1272). The only definition of the plans.
 *
 * The Worker enforces these values (worker/services/entitlements.ts) and the
 * plan cards are written from them, so the two cannot disagree.
 *
 * A value is one of:
 *   null         nobody has decided. Nothing is promised for it. What happens
 *                meanwhile is the entitlement's `undecided`.
 *   "unlimited"  decided: no limit from the plan
 *   a number     the limit. 0 means the plan does not include it.
 *   a list       exactly what is included. [] means nothing.
 *
 * No number here is a suggestion. Filling one in is an owner decision (#1304),
 * and PLAN_MATRIX_VERSION changes with it.
 */
export const PLAN_MATRIX_VERSION = "2026-12-26.1";

export const PLAN_IDS = ["concept", "studio", "production"] as const;
/** What an account subscribes to. */
export type PlanId = (typeof PLAN_IDS)[number];
export type PaidPlan = Exclude<PlanId, "concept">;
export const FREE_PLAN = "concept" satisfies PlanId;
export const PAID_PLANS = PLAN_IDS.filter((id): id is PaidPlan => id !== FREE_PLAN) as [PaidPlan, ...PaidPlan[]];

/**
 * How a project is set up. Chosen for each project and stored with it. It has
 * the plans' names and is still not a plan: `project.modes` says which modes a
 * plan may start, and an existing project keeps its mode when the plan changes.
 */
export const PROJECT_MODES = PLAN_IDS;
export type ProjectMode = (typeof PROJECT_MODES)[number];

export const isPlan = (value: unknown): value is PlanId => (PLAN_IDS as readonly unknown[]).includes(value);
/** An unknown plan name is the free plan, never a paid one. */
export const planOf = (value: unknown): PlanId => (isPlan(value) ? value : FREE_PLAN);
export const paidPlan = (value: unknown): value is PaidPlan => isPlan(value) && value !== FREE_PLAN;
export const planRank = (plan: PlanId) => PLAN_IDS.indexOf(plan);

/**
 * The words of each plan. `words` says only what the app does today, and may not
 * contradict the matrix below: when a value is decided, read them again. `open`
 * says whether the plan can be chosen; the server's checkout reads it too.
 * Prices come from Stripe alone.
 */
export const planInfo: Record<PlanId, { name: string; description: string; highlighted: boolean; words: readonly string[]; open: boolean }> = {
  concept: {
    name: "Concept", description: "For trying the app and working by hand.", highlighted: false,
    words: ["Editing by hand", "Takes of a scene", "Review links for your clients"], open: true,
  },
  studio: {
    name: "Studio", highlighted: true,
    // No project level changes a tool yet, so a buyer must be able to read that first.
    description: "For regular work. Today it has the same tools as Concept.",
    words: ["Everything in Concept", "No monthly tokens yet"], open: true,
  },
  production: { name: "Production", description: "Waits until a team can work in one project.", highlighted: false, words: [], open: false },
};

/** What an undecided value means until somebody decides. */
type Undecided =
  /** As before plans had limits: only the limits that apply to everyone. */
  | "as-before"
  /** Not offered. */
  | "refused";

interface Common {
  label: string;
  undecided: Undecided;
  /** False: no code can deliver or check it yet, so a value for it would be an empty promise. */
  built: boolean;
}
interface Limit extends Common {
  type: "limit";
  unit: "bytes" | "count" | "credits" | "tokens" | "days" | "class";
  /** How often the count starts again. Without it, the limit is on what exists now. */
  per?: "day" | "period";
  /** "unlimited" cannot be delivered, so only a number can be promised. */
  numberOnly?: true;
  /** One line for a plan card. */
  line(limit: number | "unlimited"): string;
}
interface Choice extends Common {
  type: "choice";
  /** Every name the product knows, with its words on a plan card. */
  options: Readonly<Record<string, string>>;
  line(names: string[]): string;
}
export type EntitlementDefinition = Limit | Choice;

const define = <T extends Record<string, EntitlementDefinition>>(all: T) => all;
const list = (names: string[]) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
const count = (n: number | "unlimited", one: string, many: string, after = "") =>
  `${n === "unlimited" ? "Unlimited" : n.toLocaleString("en-US")} ${n === 1 ? one : many}${after}`;
const bytes = (n: number) => {
  for (const [unit, size] of [["TB", 1e12], ["GB", 1e9], ["MB", 1e6]] as const) if (n >= size) return `${Number((n / size).toFixed(1))} ${unit}`;
  return `${n.toLocaleString("en-US")} bytes`;
};

export const ENTITLEMENTS = define({
  "project.modes": { type: "choice", label: "Project modes", undecided: "refused", built: true,
    options: { concept: "Concept", studio: "Studio", production: "Production" }, line: (n) => `${list(n)} projects` },
  "project.count": { type: "limit", unit: "count", label: "Projects", undecided: "as-before", built: true, line: (n) => count(n, "project", "projects") },

  // Generation
  "generation.kinds": { type: "choice", label: "Generation", undecided: "as-before", built: true,
    options: { breakdown: "scene breakdowns", commands: "written scene edits", image: "images", object: "objects", world: "worlds", segmentation: "splitting a model into parts", image_layout: "layouts from a picture" },
    line: (n) => `Generate ${list(n)}` },
  "generation.quality": { type: "choice", label: "Generation quality", undecided: "as-before", built: true,
    options: { draft: "draft", final: "final" }, line: (n) => `Quality: ${list(n)}` },
  "models.assistance": { type: "choice", label: "Assistance models", undecided: "as-before", built: false, options: {}, line: list },
  "context.tokens": { type: "limit", unit: "tokens", label: "Text a model reads at once", undecided: "as-before", built: false, line: (n) => count(n, "token", "tokens", " of context") },
  "queue.priority": { type: "limit", unit: "class", label: "Queue priority", undecided: "as-before", built: false, line: (n) => (n ? "Priority in the queue" : "Standard queue") },
  "jobs.running": { type: "limit", unit: "count", label: "Jobs running at once", undecided: "as-before", built: true, numberOnly: true, line: (n) => count(n, "job", "jobs", " at a time") },
  "jobs.open": { type: "limit", unit: "count", label: "Jobs queued or running", undecided: "as-before", built: true, line: (n) => count(n, "job", "jobs", " waiting or running") },
  "jobs.day": { type: "limit", unit: "count", per: "day", label: "Generations in a day", undecided: "as-before", built: true, line: (n) => count(n, "generation", "generations", " a day") },
  "jobs.period": { type: "limit", unit: "count", per: "period", label: "Generations in a month", undecided: "as-before", built: true, line: (n) => count(n, "generation", "generations", " a month") },

  // Money
  "credits.monthly": { type: "limit", unit: "credits", per: "period", label: "Credits each month", undecided: "refused", built: true, numberOnly: true, line: (n) => count(n, "credit", "credits", " a month") },
  "spending.credits": { type: "limit", unit: "credits", label: "Spending ceiling", undecided: "as-before", built: true, line: (n) => count(n, "credit", "credits", " spending ceiling") },

  // Files
  "storage.bytes": { type: "limit", unit: "bytes", label: "Storage", undecided: "as-before", built: true, line: (n) => (n === "unlimited" ? "Unlimited storage" : `${bytes(n)} of storage`) },
  "export.kinds": { type: "choice", label: "Exports", undecided: "as-before", built: true,
    options: { previs: "previs", stage: "stage", engine: "game engine", bim: "BIM" }, line: (n) => `Export ${list(n)} packages` },

  // Connections and sharing
  "connector.kinds": { type: "choice", label: "Connected apps", undecided: "as-before", built: true,
    options: { blender: "Blender", unreal: "Unreal", unity: "Unity", assistant: "assistants", other: "other apps" }, line: (n) => `Connect ${list(n)}` },
  "token.count": { type: "limit", unit: "count", label: "App tokens", undecided: "as-before", built: true, line: (n) => count(n, "app token", "app tokens") },
  "review-link.count": { type: "limit", unit: "count", label: "Open review links", undecided: "as-before", built: true, line: (n) => count(n, "open review link", "open review links") },

  // Not built. They are listed so that nobody promises them somewhere else.
  "team.seats": { type: "limit", unit: "count", label: "Team seats", undecided: "refused", built: false, line: (n) => count(n, "seat", "seats") },
  "history.days": { type: "limit", unit: "days", label: "History kept", undecided: "as-before", built: false, line: (n) => count(n, "day", "days", " of history") },
  "support.priority": { type: "limit", unit: "class", label: "Support", undecided: "refused", built: false, line: (n) => (n ? "Priority support" : "Community support") },
});

export type EntitlementKey = keyof typeof ENTITLEMENTS;
type KeysOf<T> = { [K in EntitlementKey]: (typeof ENTITLEMENTS)[K] extends { type: T } ? K : never }[EntitlementKey];
export type LimitKey = KeysOf<"limit">;
export type ChoiceKey = KeysOf<"choice">;
export const ENTITLEMENT_KEYS = Object.keys(ENTITLEMENTS) as EntitlementKey[];

export type LimitValue = number | "unlimited" | null;
export type ChoiceValue = readonly string[] | "unlimited" | null;
export type PlanValue<K extends EntitlementKey> = K extends LimitKey ? LimitValue : ChoiceValue;
export type PlanValues = { [K in EntitlementKey]: PlanValue<K> };

const UNDECIDED = Object.fromEntries(ENTITLEMENT_KEYS.map((key) => [key, null])) as PlanValues;

/**
 * The matrix. Only the project modes are decided: they are the rule that was
 * already enforced. Everything else waits for #1304, #1310 and #1241.
 */
export const planMatrix: Record<PlanId, PlanValues> = {
  concept: { ...UNDECIDED, "project.modes": ["concept"] },
  studio: { ...UNDECIDED, "project.modes": ["concept", "studio"] },
  production: { ...UNDECIDED, "project.modes": ["concept", "studio", "production"] },
};

/**
 * Rules that are not part of one plan. Each waits for the owner, and null keeps
 * what happened before: a failed payment ends the plan at once (#1244, #1279),
 * and nobody can be given a plan by hand (#1314, #1280).
 */
export const planRules: { graceDays: number | null; overrideMaxDays: number | null } = { graceDays: null, overrideMaxDays: null };

/** Why a value cannot be used, or null when it can. A wrong value never becomes "no limit". */
export function valueProblem(key: EntitlementKey, value: unknown): string | null {
  const def: EntitlementDefinition = ENTITLEMENTS[key];
  if (value === null) return null;
  if (!def.built) return `${def.label} cannot be delivered yet`;
  if (value === "unlimited") return def.type === "limit" && def.numberOnly ? `${def.label} needs a number: nothing can deliver it without one` : null;
  if (def.type === "limit") return Number.isSafeInteger(value) && (value as number) >= 0 ? null : `${def.label} needs a whole number`;
  if (!Array.isArray(value)) return `${def.label} needs a list`;
  const unknown = value.find((name) => !Object.hasOwn(def.options, name));
  return unknown === undefined ? null : `${def.label} does not know ${JSON.stringify(unknown)}`;
}

/** The line a card shows for one value, or null when there is nothing to promise. */
export function planLine(key: EntitlementKey, value: PlanValues[EntitlementKey]): string | null {
  const def: EntitlementDefinition = ENTITLEMENTS[key];
  if (value === null || value === 0 || valueProblem(key, value)) return null;
  if (def.type === "limit") return def.line(value as number | "unlimited");
  const names = value === "unlimited" ? Object.keys(def.options) : (value as string[]);
  return names.length ? def.line(names.map((name) => def.options[name])) : null;
}

export interface PlanLine { key: EntitlementKey; text: string }
/** Everything a plan card may say, in the order of ENTITLEMENTS. */
export const planLines = (plan: PlanId): PlanLine[] =>
  ENTITLEMENT_KEYS.flatMap((key) => {
    const text = planLine(key, planMatrix[plan][key]);
    return text ? [{ key, text }] : [];
  });

export type PlanTier = PlanId;
/** The plan cards, in the order every page lists them: the words above, then a line for each value the server enforces. */
export const PLANS: ReadonlyArray<{ id: PlanId; name: string; description: string; highlighted: boolean; includes: string[]; open: boolean }> =
  PLAN_IDS.map((id) => {
    const { words, ...info } = planInfo[id];
    return { id, ...info, includes: info.open ? [...words, ...planLines(id).map((line) => line.text)] : [] };
  });

// ---- What the Worker answers ------------------------------------------------

/** `details` of every refusal by a plan, whatever the route. */
export interface PlanRefusal {
  /** `not_included`: the plan does not have it. `plan_limit`: it has, and it is used up. */
  reason: "not_included" | "plan_limit";
  entitlement: EntitlementKey;
  plan: PlanId;
  /** Null for something that is included or not, rather than counted. */
  limit: number | null;
  used: number | null;
  /** The cheapest higher plan that would allow it, or null when none does. */
  upgradeTo: PlanId | null;
  /** When the count starts again (ISO), or null when it does not. */
  resetsAt: string | null;
}

export interface EntitlementStatus {
  key: EntitlementKey;
  label: string;
  /** `undecided`: the owner has set no value. Show nothing about it. */
  state: "set" | "undecided";
  limit: number | "unlimited" | null;
  /** Included names, for an entitlement that is a list. */
  included: string[] | null;
  unit: string | null;
  used: number | null;
  resetsAt: string | null;
  text: string | null;
}

/** GET /api/account/entitlements */
export interface AccountEntitlements {
  version: string;
  plan: PlanId;
  name: string;
  /** Where the plan comes from. `grace`: a payment failed and the plan is kept until `until`. `override`: an operator gave it. */
  source: "free" | "subscription" | "grace" | "override";
  /** When this plan ends by itself (ISO): grace, override, or a cancelled subscription. Null when it does not. */
  until: string | null;
  /** The billing period from Stripe, or null on the free plan. */
  period: { start: string; end: string } | null;
  entitlements: EntitlementStatus[];
}
