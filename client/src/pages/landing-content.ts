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
 * Scene concepts for the hero carousel and the concepts grid.
 *
 * The images are the original illustrations from the approved Landing v3
 * design, copied byte for byte into client/public/landing/. They are concept
 * art, not a record of customer projects or of what a given generation run
 * produced, so captions describe the scene and its discipline rather than
 * naming a project or claiming it was made with the app. An entry without a
 * `src` is skipped; with no `src` at all, the stage and grid do not render.
 *
 * Held from publication: the design pack's scenographist-features1.webp (a
 * marketing composite with UI overlays and a third-party generator mark on
 * its inset render) and scenographist-pricing.webp (unused by Landing v3).
 */
export interface ShowcaseItem {
  title: string;
  kind: string;
  alt: string;
  src?: string;
}

export const SHOWCASE_HEADING = "Scene concepts";

export const SHOWCASE: ReadonlyArray<ShowcaseItem> = [
  {
    title: "Sculpted lounge bar",
    kind: "Scene concept · Stage",
    alt: "Lounge bar with white sculpted arches, a red ribbon ceiling and a long glass counter above a city at dusk",
    src: "/landing/scenographist-slider2.webp",
  },
  {
    title: "Freighter corridor",
    kind: "Scene concept · Game",
    alt: "Fog-filled industrial corridor with grated floors, pipework and a glowing ring doorway at the far end",
    src: "/landing/scenographist-features3.webp",
  },
  {
    title: "Arched event hall",
    kind: "Scene concept · Set design",
    alt: "White arched hall with tall glass windows, set tables and white flowering trees",
    src: "/landing/scenographist-slider.webp",
  },
  {
    title: "Mirror pavilion",
    kind: "Scene concept · Architecture",
    alt: "Four views of a concrete pavilion with arches and curved roof openings over still water at sunset",
    src: "/landing/scenographist-features2.webp",
  },
  {
    title: "Terrace lounge",
    kind: "Scene concept · Interior",
    alt: "Rooftop terrace with velvet sofas, brass tables and a city skyline at golden hour",
    src: "/landing/scenographist-slider3.webp",
  },
  {
    title: "Gilded palace hall",
    kind: "Scene concept · Film",
    alt: "Palace hall with gilded carved columns, a patterned marble floor and warm ceiling light",
    src: "/landing/scenographist-slider4.webp",
  },
];

/** The public guide index in this app (#550); it needs no account. */
export const DOCS_URL = "/guides";

export const FOOTER_LINKS: ReadonlyArray<{ label: string; href: string }> = [
  { label: "About", href: "https://scenographist.com/about" },
  { label: "Support", href: "https://scenographist.com/support" },
  { label: "Terms", href: "https://scenographist.com/tos" },
  { label: "Privacy", href: "https://scenographist.com/privacy-policy" },
];

/** Auto-advance interval for the hero image stage. */
export const HERO_INTERVAL_MS = 5000;
