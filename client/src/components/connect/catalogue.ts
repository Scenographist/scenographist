/**
 * Connect directory catalogue (#141). Each connector states how data moves,
 * so the directory never calls a file export "live":
 *  - live:      changes flow while both sides are open (the MCP endpoint, #142)
 *  - versioned: explicit, numbered exchanges (Drive import #146, Speckle #143);
 *              their shared boundary is shared/connect-contract.ts (connect/v1)
 *  - files:     a one-off file package; nothing updates afterwards
 * Availability is what this build actually does, not what is planned.
 */
import { applicationStatus, type Application, type ApplicationState } from "@shared/connector-applications";

export type ExchangeMode = "live" | "versioned" | "files";
export type Direction = "in" | "out" | "two-way";
export type ConnectorGroup = "venue" | "automation" | "handoff";
export type Availability =
  /** Built and usable in this build. */
  | "available"
  /** Not built yet; the issue tracks it. */
  | "planned"
  /** One application, read from its dated records (shared/connector-applications.ts, #1283). */
  | Exclude<ApplicationState, "available">;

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
  /** Left out for an application: its state comes from its records only. */
  availability?: Availability;
  /** One named application (#1283). */
  application?: Application;
  /** What does not arrive, or cannot be done. */
  lost?: string;
  /** How to start, one step each. */
  setup?: string[];
  /** Which plans have it. */
  plan?: string;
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
  partial: "Partly tested",
  untested: "Not tested yet",
  unopened: "Not yet opened in",
  stale: "Last test is out of date",
  failed: "Last test failed",
};

/** What the card may say now. An application can read Available only from a record. */
export const availabilityOf = (c: Connector, now = Date.now()): Availability =>
  c.application ? applicationStatus(c.application, now).state : c.availability ?? "planned";
export const availabilityText = (c: Connector, now = Date.now()) => {
  const state = availabilityOf(c, now);
  return state === "unopened" ? `${AVAILABILITY_LABELS.unopened} ${c.name}` : AVAILABILITY_LABELS[state];
};

// Every plan connects everything as the plans are set today (shared/plans.ts, "connector.kinds").
const EVERY_PLAN = "In every plan today";
const ASSISTANT_DATA = "It can read and edit your scenes, and make exports if you allow it";
const ASSISTANT_LOST = "It cannot open your source files, read your account details, or publish a take";
const SIGN_IN = "Paste the address. The assistant sends you here to sign in and choose what it may do.";
const TOKEN = "If it asks for a token instead, create one in Settings and paste it as an Authorization: Bearer header.";
const PACKAGE_STEP = "In Studio, open Export and choose the Engine pack.";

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
    note: "Any tool that speaks MCP, with a token from Settings or by signing in. Each connection is listed below.",
  },
  {
    id: "claude",
    name: "Claude",
    application: "claude",
    group: "automation",
    direction: "two-way",
    mode: "live",
    data: ASSISTANT_DATA,
    lost: ASSISTANT_LOST,
    categories: ["cad"],
    setup: ["In Claude, add a custom connector.", SIGN_IN, TOKEN],
    plan: EVERY_PLAN,
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    application: "chatgpt",
    group: "automation",
    direction: "two-way",
    mode: "live",
    data: ASSISTANT_DATA,
    lost: ASSISTANT_LOST,
    categories: ["cad"],
    setup: ["We do not know yet which ChatGPT plans and settings allow a connector like this one.", SIGN_IN, TOKEN],
    plan: EVERY_PLAN,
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
  {
    id: "godot",
    name: "Godot",
    application: "godot",
    group: "handoff",
    direction: "out",
    mode: "files",
    data: "Shapes, sizes, places, materials and collision, as GLB files",
    lost: "Windows keep a solid wall. Nothing updates after you import it, and edits do not come back.",
    categories: ["cad"],
    setup: [PACKAGE_STEP, "Pick Godot 4 and copy the files into your project."],
    plan: EVERY_PLAN,
    href: "/studio",
  },
  {
    id: "blender",
    name: "Blender",
    application: "blender",
    group: "handoff",
    direction: "out",
    mode: "files",
    data: "Shapes, sizes, places and materials, as a GLB file",
    lost: "Generated models arrive as plain boxes in a published take. Nothing updates after you import it, and edits do not come back.",
    categories: ["cad"],
    setup: ["In Studio, open Takes and publish one, or open Export.", "In Blender, choose File, Import, glTF 2.0 and pick the GLB file."],
    plan: EVERY_PLAN,
    href: "/studio",
  },
  {
    id: "unreal",
    name: "Unreal Engine",
    application: "unreal",
    group: "handoff",
    direction: "out",
    mode: "files",
    data: "The Engine pack writes files named the way Unreal Engine expects",
    lost: "We do not know what is lost: nobody has opened our files in Unreal Engine.",
    categories: ["cad"],
    setup: [PACKAGE_STEP, "Pick Unreal Engine 5 and import the files. Check sizes and collision yourself."],
    plan: EVERY_PLAN,
    href: "/studio",
  },
  {
    id: "unity",
    name: "Unity",
    application: "unity",
    group: "handoff",
    direction: "out",
    mode: "files",
    data: "The Engine pack writes files named the way Unity expects",
    lost: "We do not know what is lost: nobody has opened our files in Unity.",
    categories: ["cad"],
    setup: [PACKAGE_STEP, "Pick Unity 6 and import the files with the glTFast package. Check sizes and collision yourself."],
    plan: EVERY_PLAN,
    href: "/studio",
  },
];

/** Every word of the query appears in the name, data, availability, direction or group; case does not matter. */
export function searchConnectors(connectors: readonly Connector[], query: string, category: AppCategory | "all"): Connector[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return connectors.filter((c) => {
    if (category !== "all" && !c.categories.includes(category)) return false;
    const text = [c.name, c.data, availabilityText(c), DIRECTION_LABELS[c.direction], MODE_LABELS[c.mode], GROUPS.find((g) => g.id === c.group)?.title]
      .join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
