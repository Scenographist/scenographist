/**
 * Connect directory catalogue (#141). Each connector states how data moves,
 * so the directory never calls a file export "live":
 *  - live:      changes flow while both sides are open (the MCP endpoint, #142)
 *  - versioned: explicit, numbered exchanges (Drive import #146, Speckle #143);
 *              their shared boundary is shared/connect-contract.ts (connect/v1)
 *  - files:     a one-off file package; nothing updates afterwards
 * Availability is what this build actually does, not what is planned.
 */
export type ExchangeMode = "live" | "versioned" | "files";
export type Direction = "in" | "out" | "two-way";
export type ConnectorGroup = "venue" | "automation" | "handoff";
export type Availability =
  /** Built and usable in this build. */
  | "available"
  /** Not built yet; the issue tracks it. */
  | "planned"
  /** Our side is built, but no receiving application has been verified. */
  | "unverified";

/** What an integration carries, as the Apps page filters it (#843). */
export type AppCategory = "images" | "video" | "cad";

export interface Connector {
  id: string;
  name: string;
  group: ConnectorGroup;
  direction: Direction;
  mode: ExchangeMode;
  data: string;
  /** Empty when it carries none of these, such as documents. */
  categories: AppCategory[];
  availability: Availability;
  /** Where it lives in the app, when it is available. */
  href?: string;
  issue?: number;
  note?: string;
}

export const GROUPS: { id: ConnectorGroup; title: string; description: string }[] = [
  { id: "venue", title: "Venue input", description: "Plans, photos and briefs coming into a project." },
  { id: "automation", title: "Scene automation", description: "Tools that read and edit scenes through Live link tokens." },
  { id: "handoff", title: "Handoff", description: "What leaves Scenographist for other teams and software." },
];

export const MODE_LABELS: Record<ExchangeMode, string> = {
  live: "Live sync",
  versioned: "Versioned exchange",
  files: "Files only · not live sync",
};
export const DIRECTION_LABELS: Record<Direction, string> = {
  in: "Into Scenographist",
  out: "Out of Scenographist",
  "two-way": "Two-way",
};
export const AVAILABILITY_LABELS: Record<Availability, string> = {
  available: "Available",
  planned: "Not available yet",
  unverified: "Receiving application not verified",
};

export const CONNECTORS: Connector[] = [
  {
    id: "image-layout",
    name: "Photos and plans",
    group: "venue",
    direction: "in",
    mode: "files",
    data: "Venue photos and plan images, laid out as a scene draft",
    categories: ["images"],
    availability: "available",
    href: "/dashboard",
  },
  {
    id: "google-drive",
    name: "Google Drive",
    group: "venue",
    direction: "in",
    mode: "versioned",
    data: "Selected venue briefs and AV schedules, with version and import time",
    categories: [],
    availability: "planned",
    issue: 146,
  },
  {
    id: "speckle",
    name: "Speckle",
    group: "venue",
    direction: "in",
    mode: "versioned",
    data: "A selected Revit or Rhino model version, read only, with units, coordinates and source ids",
    categories: ["cad"],
    availability: "planned",
    issue: 1124,
    note: "This app cannot connect to Speckle or import a model from it yet.",
  },
  {
    id: "mcp",
    name: "MCP clients",
    group: "automation",
    direction: "two-way",
    mode: "live",
    data: "Scenes, objects and the change log; edits go through the same checks as the app",
    categories: ["cad"],
    availability: "available",
    href: "/settings",
    note: "Verified with Claude Code (initialize, tool list, revocation). Each token is listed below.",
  },
  {
    id: "dcc-bridges",
    name: "Blender, Unreal Engine and Unity",
    group: "automation",
    direction: "two-way",
    mode: "live",
    data: "The same MCP tools, through a bridge you install in the tool",
    categories: ["cad"],
    availability: "unverified",
    note: "No bridge inside these applications has been verified yet; a token for them works only through an MCP client you configure.",
  },
  {
    id: "handoff-packs",
    name: "Handoff packs",
    group: "handoff",
    direction: "out",
    mode: "files",
    data: "Previs, stage, engine (UE5, Unity 6, Godot 4) and BIM packages",
    categories: ["cad"],
    availability: "available",
    href: "/dashboard",
  },
  {
    id: "frozen-takes",
    name: "Published takes",
    group: "handoff",
    direction: "out",
    mode: "versioned",
    data: "A frozen take, stored as a package and downloaded as a file",
    categories: ["images", "cad"],
    availability: "available",
    href: "/dashboard",
    note: "In Studio, open Takes and choose Publish. Publishing does not send the package to anyone.",
  },
];

/** Every word of the query appears in the name, data, availability, direction or group; case does not matter. */
export function searchConnectors(connectors: readonly Connector[], query: string, category: AppCategory | "all"): Connector[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return connectors.filter((c) => {
    if (category !== "all" && !c.categories.includes(category)) return false;
    const text = [c.name, c.data, AVAILABILITY_LABELS[c.availability], DIRECTION_LABELS[c.direction], MODE_LABELS[c.mode], GROUPS.find((g) => g.id === c.group)?.title]
      .join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
