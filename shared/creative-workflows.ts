import { z } from "zod";

export const categories = [
  "Image Rendering", "Video Rendering", "CAD/3D Parameters", "Film Productions",
  "Animations", "Perspective Recommendations", "DnD Integrations",
] as const;
export type WorkflowCategory = typeof categories[number];
export const workflowScopes = ["all", "image", "video", "cad", "film", "animation", "perspective", "dnd", "none"] as const;
export type WorkflowScope = typeof workflowScopes[number];
const scopeByCategory = ["image", "video", "cad", "film", "animation", "perspective", "dnd"] as const;
const id = z.string().regex(/^C(?:0[1-9]|1[0-3])$/);
const word = z.string().min(1).max(200);
const artifact = z.enum(["scene", "still", "film", "part", "score", "viewpoint", "reference", "package"]);
const parameter = z.discriminatedUnion("type", [
  z.object({ name: word, type: z.literal("number"), unit: z.enum(["m", "deg", "tick", "frame"]), min: z.number().finite(), max: z.number().finite() }).strict(),
  z.object({ name: word, type: z.literal("text") }).strict(),
]);
const definition = z.object({
  id, version: z.literal("1.0.0"), category: z.enum(categories), name: word, action: word,
  aliases: z.array(word).min(2), parameters: z.array(parameter).min(1),
  constraints: z.array(word).min(1), input: artifact, output: artifact,
  referenceRoles: z.array(word).min(1), receiver: word,
  exposure: z.literal("public-guide"), exampleRights: z.literal("authored-synthetic"),
  validation: z.array(word).min(1), cost: z.enum(["manual", "capability-required"]),
  capability: z.literal("generation.video").optional(),
  entry: z.enum(["guide", "manual-scene", "manual-part", "experience", "handoff"]),
}).strict().superRefine((card, ctx) => {
  const names = new Set(card.parameters.map(value => value.name));
  if (names.size !== card.parameters.length || card.parameters.some(value => value.type === "number" && value.min > value.max))
    ctx.addIssue({ code: "custom", message: "Parameter names and numeric ranges must be meaningful" });
  if (card.cost === "capability-required" && card.entry !== "guide")
    ctx.addIssue({ code: "custom", message: "Execution is not provided through task search" });
});
export type CreativeWorkflow = z.infer<typeof definition>;

const number = (name: string, unit: "m" | "deg" | "tick" | "frame", min = 0, max = 1000) =>
  ({ type: "number" as const, name, unit, min, max });
const text = (name: string) => ({ type: "text" as const, name });
type CardInput = Omit<CreativeWorkflow, "version" | "exposure" | "exampleRights" | "category"> & { category: number };
const card = ({ category, ...value }: CardInput): CreativeWorkflow => definition.parse({
  ...value, category: categories[category], version: "1.0.0", exposure: "public-guide", exampleRights: "authored-synthetic",
});

export const creativeWorkflows = [
  card({ id: "C01", category: 0, name: "Scenographic Scenes", action: "Frame a stage still from the audience",
    aliases: ["train platform from audience", "theater sightlines", "stage still"], parameters: [number("eyeHeight", "m", .1)],
    constraints: ["Keep the approved performer and scenery marks"], input: "scene", output: "still", referenceRoles: ["Blocking plan", "Palette"],
    receiver: "Image review", validation: ["Fixed viewpoint", "Read silhouette against scrim"], cost: "capability-required", entry: "guide" }),
  card({ id: "C02", category: 0, name: "Architectural Visuals", action: "Compare finishes from one saved camera",
    aliases: ["gallery entrance still", "archviz lobby", "gallery still"], parameters: [text("camera"), number("eyeHeight", "m", .1)],
    constraints: ["Hold the camera, material scope and exposure constant"], input: "scene", output: "still", referenceRoles: ["Reference view"],
    receiver: "Image review", validation: ["Same camera", "Two identified finishes"], cost: "capability-required", entry: "guide" }),
  card({ id: "C03", category: 1, name: "Dynamic Walkthroughs", action: "Walk a saved route with repeated visits",
    aliases: ["gallery walkthrough", "flythrough with a revisit"], parameters: [text("route"), number("duration", "frame", 1, 1000000)],
    constraints: ["Keep occurrence order and exact shot duration"], input: "scene", output: "film", referenceRoles: ["Route"],
    receiver: "Walkthrough preview", validation: ["Revisit identity", "Frame count"], cost: "capability-required", capability: "generation.video", entry: "guide" }),
  card({ id: "C04", category: 1, name: "Narrative-Driven Clips", action: "Plan a cut that preserves the eyeline",
    aliases: ["signal ferry office clip", "visual storytelling", "narrative clip"], parameters: [text("shot"), number("cut", "frame", 0, 1000000)],
    constraints: ["Keep approved marks and conceal the object until the cut"], input: "scene", output: "film", referenceRoles: ["Shot notes"],
    receiver: "Editorial preview", validation: ["Eyeline", "Cut frame"], cost: "capability-required", capability: "generation.video", entry: "guide" }),
  card({ id: "C05", category: 2, name: "Model Generation", action: "Create a dimensioned native part",
    aliases: ["build museum frame", "fabrication from scratch", "create opening"], parameters: [number("width", "m", .001), number("depth", "m", .001)],
    constraints: ["Use a supported part or proxy and keep estimated geometry separate from fabrication"], input: "scene", output: "part", referenceRoles: ["Dimensioned drawing"],
    receiver: "Native part preview", validation: ["Positive lengths", "Supported profile"], cost: "manual", entry: "manual-part" }),
  card({ id: "C06", category: 2, name: "Parameter Tweaks", action: "Resize an existing opening",
    aliases: ["widen aperture", "resize the opening", "change display width"], parameters: [text("target"), number("width", "m", .001)],
    constraints: ["Keep all protected transforms and placements"], input: "scene", output: "scene", referenceRoles: ["Current drawing"],
    receiver: "Studio inspector", validation: ["Existing target", "Only approved width changes"], cost: "manual", entry: "manual-scene" }),
  card({ id: "C07", category: 3, name: "Scene Setup", action: "Set performer and prop marks",
    aliases: ["ferry handover blocking", "actor marks", "scene blocking"], parameters: [text("performer"), number("markX", "m", -1000)],
    constraints: ["Keep the prop on an independently named mark"], input: "scene", output: "scene", referenceRoles: ["Blocking notes"],
    receiver: "Studio inspector", validation: ["Stable mark identity"], cost: "manual", entry: "manual-scene" }),
  card({ id: "C08", category: 3, name: "Post-Production", action: "Move an identified cue on the score",
    aliases: ["move return cue", "retime edit", "cue retiming"], parameters: [text("cue"), number("offset", "tick", -900719925474099, 900719925474099)],
    constraints: ["Preserve the original frame rate and project clock"], input: "score", output: "score", referenceRoles: ["Cue sheet"],
    receiver: "Rehearsal", validation: ["Exact tick", "Unchanged cue ID"], cost: "manual", entry: "guide" }),
  card({ id: "C09", category: 4, name: "Object Motion", action: "Test a pivot and loop seam",
    aliases: ["clockwork moon motion", "clockwork moon", "spin a prop"], parameters: [number("pivotX", "m", -1000), number("loopEnd", "tick", 1, 900719925474099)],
    constraints: ["Match first and last transforms at the loop seam"], input: "scene", output: "score", referenceRoles: ["Prop layout"],
    receiver: "Motion plan", validation: ["Pivot", "Loop closure"], cost: "capability-required", entry: "guide" }),
  card({ id: "C10", category: 4, name: "Environmental Dynamics", action: "Order environmental changes against cues",
    aliases: ["courtyard shadow", "weather and animated sunlight", "shadow motion"], parameters: [number("sunAngle", "deg", 0, 360), text("cue")],
    constraints: ["Record each cue and preserve the marked time of the shadow"], input: "scene", output: "score", referenceRoles: ["Site drawing"],
    receiver: "Rehearsal plan", validation: ["Cue order", "Documented assumption"], cost: "capability-required", entry: "guide" }),
  card({ id: "C11", category: 5, name: "Narrative-Driven", action: "Choose a viewpoint for a return reveal",
    aliases: ["choose camera for second encounter", "which POV", "return reveal"], parameters: [text("visit"), number("eyeHeight", "m", .1)],
    constraints: ["Keep the first visit concealed"], input: "scene", output: "viewpoint", referenceRoles: ["Visitor route"],
    receiver: "Experience Studio", validation: ["Distinct visit IDs", "Recorded viewpoint"], cost: "manual", entry: "experience" }),
  card({ id: "C12", category: 6, name: "Input-Enhanced", action: "Use a measured plan and compare a sketch",
    aliases: ["match sketch and marked plan", "blueprint overlay", "measured reference"], parameters: [text("reference"), number("metresPerUnit", "m", .001)],
    constraints: ["Use verified scale for geometry and a sketch only for reference"], input: "reference", output: "scene", referenceRoles: ["Measured plan", "Sketch"],
    receiver: "Project reference review", validation: ["Reference ownership", "Verified scale"], cost: "manual", entry: "guide" }),
  card({ id: "C13", category: 6, name: "Output Customization", action: "Prepare a client comparison from approved material",
    aliases: ["client comparison", "before and after presentation", "client handoff"], parameters: [text("take"), text("receiver")],
    constraints: ["Exclude restricted material and identify the frozen revision"], input: "scene", output: "package", referenceRoles: ["Approved take"],
    receiver: "Export package", validation: ["Frozen revision", "Permission scope"], cost: "manual", entry: "handoff" }),
] as const satisfies readonly CreativeWorkflow[];

export type WorkflowCapability = { id: string; state: string };
export function workflowAvailability(card: CreativeWorkflow, inventory: readonly WorkflowCapability[]) {
  if (card.cost === "manual") return { state: "manual" as const, label: "Manual · 0 credits" };
  const available = card.capability && inventory.some(item => item.id === card.capability && item.state === "available");
  return { state: "guide" as const, label: available ? "Guide only · open an approved tool to run" : "Execution unavailable · guide only" };
}
const normalize = (value: string) => value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const ignored = new Set(["a", "an", "the", "for", "to", "from", "and", "in", "on", "with", "of"]);
const tokens = (value: string) => normalize(value).split(" ").filter(word => word && !ignored.has(word));

/** Only public guide records are indexed. An active search never starts a job. */
export function searchWorkflows(query: string, scope: WorkflowScope, inventory: readonly WorkflowCapability[]) {
  const q = normalize(query.slice(0, 160));
  const terms = tokens(q);
  if (!terms.length || scope === "none") return [];
  return creativeWorkflows.flatMap(card => {
    const categoryIndex = categories.indexOf(card.category);
    if (scope !== "all" && scopeByCategory[categoryIndex] !== scope) return [];
    const phrases = [card.id, card.name, card.action, ...card.aliases];
    const strong = phrases.some(candidate => normalize(candidate) === q);
    const index = new Set(phrases.flatMap(tokens));
    // Refuse broad queries with unsupported words instead of ranking a loose
    // category match (e.g. "film production tax rebate").
    if (!strong && (terms.length < 2 || !terms.every(term => index.has(term)))) return [];
    const aliasScore = Math.max(...phrases.map(phrase => tokens(phrase).filter(token => terms.includes(token)).length));
    return [{ card, rank: strong ? 100 : aliasScore, availability: workflowAvailability(card, inventory) }];
  }).sort((a, b) => b.rank - a.rank || a.card.id.localeCompare(b.card.id)).slice(0, 6);
}

export function bindWorkflowParameters(card: CreativeWorkflow, values: Record<string, unknown>) {
  if (Object.keys(values).length !== card.parameters.length)
    throw new Error("Supply exactly the declared workflow variables");
  return Object.fromEntries(card.parameters.map(parameter => {
    const value = values[parameter.name];
    if (parameter.type === "text") {
      if (typeof value !== "string" || !value.trim() || value.length > 200) throw new Error(`Missing value for ${parameter.name}`);
      return [parameter.name, value];
    }
    const input = z.object({ value: z.number().finite().min(parameter.min).max(parameter.max), unit: z.literal(parameter.unit) }).strict().parse(value);
    if ((parameter.unit === "tick" || parameter.unit === "frame") && !Number.isSafeInteger(input.value))
      throw new Error(`${parameter.name} must be integral`);
    return [parameter.name, input];
  }));
}

export function checkWorkflowComposition(cards: readonly CreativeWorkflow[]) {
  for (let i = 1; i < cards.length; i++) {
    if (cards[i - 1].output !== cards[i].input)
      throw new Error(`${cards[i - 1].id} output is incompatible with ${cards[i].id} input`);
  }
}
