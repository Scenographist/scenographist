/**
 * Copy and imagery for the public landing page (Landing v3).
 *
 * Everything a marketing review has to confirm lives here, so the page itself
 * holds no claims of its own.
 */

export type PlanTier = "concept" | "studio" | "production";

export const PLAN_TIERS: ReadonlyArray<{ tier: PlanTier; name: string; highlighted: boolean }> = [
  { tier: "concept", name: "Concept", highlighted: false },
  { tier: "studio", name: "Studio", highlighted: true },
  { tier: "production", name: "Production", highlighted: false },
];

export const HERO = {
  headline: "Imagine the space.",
  headlineAccent: "Build it for real.",
  subline:
    "Describe a stage, a set, a game level or a building. Get concept renders, a textured 3D model and CAD drawings — ready for your tools.",
};

/**
 * The three "what you get" points. The design's wording promised four frames
 * per prompt, FBX and DWG export, and Blender, Unreal and Unity add-ons, none
 * of which ship today; these lines describe what the app actually does.
 */
export const POINTS: ReadonlyArray<{ k: string; t: string; d: string }> = [
  {
    k: "Imagine",
    t: "From brief to breakdown",
    d: "Write a brief or paste a script page. Scenographist lists the elements with sizes and materials, and you edit every row before anything is generated.",
  },
  {
    k: "Build",
    t: "Blockout to scale, then dress it",
    d: "Grey primitives in metres settle the space. Each object is then generated inside its measured box and stays marked visual only.",
  },
  {
    k: "Deliver",
    t: "Packages for each department",
    d: "Previs, Stage, Engine and BIM packs with USD, GLB, IFC4, DXF and MVR with GDTF, plus build sheets with cut lists for the workshop.",
  },
];

/**
 * "Made with Scenographist" showcase.
 *
 * The captions are the design's sample names. The images are held: the design
 * pack's renders have no recorded provenance, so none ship in this public
 * repository. Add an entry's `src` (a file under client/public/landing/) only
 * once marketing confirms the image is real Scenographist output and cleared
 * for use. Until at least one entry has a `src`, the hero image stage and the
 * "Made with Scenographist" grid do not render.
 */
export interface ShowcaseItem {
  title: string;
  kind: string;
  alt: string;
  src?: string;
}

export const SHOWCASE: ReadonlyArray<ShowcaseItem> = [
  { title: "Orbital Opera — main stage", kind: "3D model · Stage", alt: "Futuristic lounge with sculpted red ceiling" },
  { title: "Derelict freighter — level blockout", kind: "3D model · Game", alt: "Fog-filled sci-fi corridor" },
  { title: "Arched wedding hall", kind: "CAD · Set design", alt: "White arched event hall" },
  { title: "Mirror pavilion", kind: "Concept · Architecture", alt: "Mirrored arches over a pool" },
  { title: "Skyline terrace lounge", kind: "Concept · Interior", alt: "Rooftop terrace at golden hour" },
  { title: "Palace of the Sun King", kind: "Concept · Film", alt: "Gilded palace hall" },
];

export const DOCS_URL = "https://docs.scenographist.com";

export const FOOTER_LINKS: ReadonlyArray<{ label: string; href: string }> = [
  { label: "About", href: "https://scenographist.com/about" },
  { label: "Docs", href: DOCS_URL },
  { label: "Support", href: "https://scenographist.com/support" },
  { label: "Terms", href: "https://scenographist.com/tos" },
  { label: "Privacy", href: "https://scenographist.com/privacy-policy" },
];

/** Auto-advance interval for the hero image stage. */
export const HERO_INTERVAL_MS = 5000;
