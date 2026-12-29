/**
 * The plans, in the order every page lists them.
 *
 * `includes` holds only what the app does today; `open` says whether the plan can be
 * chosen, and the server's checkout reads it too. Prices come from Stripe alone.
 */
export type PlanTier = "concept" | "studio" | "production";

export const PLANS: ReadonlyArray<{ id: PlanTier; name: string; description: string; includes: string[]; open: boolean }> = [
  {
    id: "concept",
    name: "Concept",
    description: "For trying the app and working by hand.",
    includes: ["Editing by hand", "Takes of a scene", "Review links for your clients"],
    open: true,
  },
  {
    id: "studio",
    name: "Studio",
    // A project's level is checked against the plan (POST /api/projects), but no level changes
    // a tool yet, so a buyer must be able to read that first.
    description: "For regular work. Today it has the same tools as Concept.",
    includes: ["Everything in Concept", "No monthly tokens yet"],
    open: true,
  },
  {
    id: "production",
    name: "Production",
    description: "Waits until a team can work in one project.",
    includes: [],
    open: false,
  },
];
