/**
 * The design parameters saved with a project, and the text a chat reply is
 * made from (#1085). Lives in two JSON columns, so a new field needs no migration.
 */
import { z } from "zod";
import type { Project } from "./schema";

/** One plain word or phrase: a choice from the panel, or the person's own. */
const phrase = z.string().max(60).regex(/^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]*$/, "Use one line of plain text");
const phrases = z.array(phrase.min(1)).max(20);
const materials = z.object({ primary: phrases, secondary: phrases, accents: phrases, sustainability: phrases }).partial().strict();
const lighting = z.object({ type: phrase, intensity: phrase, time: phrase }).partial().strict();

/** An empty string or list means nothing is chosen. `styles` are the main ones; `mood` is the light's. */
const intent = {
  styles: phrases, mood: phrase, colorPalette: phrase,
  budgetLevel: z.enum(["low", "medium", "high", "unlimited"]),
};
const added = z.object({
  secondaryStyles: phrases, atmosphericStyles: phrases, excludedStyles: phrases,
  subcategory: phrase, colorMood: phrase, density: phrase, cameraView: phrase, materials, lighting,
}).partial();
export type ProjectParameters = z.infer<typeof added>;

export const newDesignIntent = added.extend({
  styles: intent.styles.default([]), mood: intent.mood.default(""), colorPalette: intent.colorPalette.default(""),
  budgetLevel: intent.budgetLevel.default("medium"),
}).strict();
/** Only the fields sent change, so two open pages do not reset each other's. A list is replaced whole. */
export const changedDesignIntent = added.extend(intent).partial().strict();

const size = z.number().positive().max(10_000);
const people = z.number().int().positive().max(1_000_000);
export const newSpatialConstraints = z.object({ width: size, depth: size, height: size, audienceCapacity: people }).partial().strict();
/** null clears a size. */
export const changedSpatialConstraints = z.object({
  width: size.nullable(), depth: size.nullable(), height: size.nullable(), audienceCapacity: people.nullable(),
}).partial().strict();

/** How much of the project's instructions a chat reply reads. The image model takes 2,000 characters in all. */
export const INSTRUCTIONS_READ = 600;

/** What a reply was made from, besides the message. */
export interface AppliedInputs {
  /** Saved parameters in the request, by their panel name. */
  parameters: string[];
  /** Characters of the instructions read, and how many there are. */
  instructions: { read: number; of: number } | null;
}

const oneLine = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, " ").trim();

/** The project's saved choices as prompt text, and which ones it holds. */
export function projectPrompt(project: Pick<Project, "designIntent" | "spatialConstraints" | "instructions">): { context: string; applied: AppliedInputs } {
  const d = project.designIntent, s = project.spatialConstraints, lines: string[] = [], parameters: string[] = [];
  const add = (name: string, parts: [label: string, value: string | string[] | undefined][]) => {
    const said = parts.map(([label, value]) => [label, Array.isArray(value) ? value.join(", ") : value] as const).filter(([, value]) => value);
    if (!said.length) return;
    parameters.push(name);
    lines.push(`${said.map(([label, value]) => `${label}: ${value}`).join("; ")}.`);
  };
  const metres = (value: number | undefined) => value ? `${value} m` : undefined;
  add("styles", [["Style", d.styles], ["secondary style", d.secondaryStyles], ["atmosphere", d.atmosphericStyles], ["avoid these styles", d.excludedStyles]]);
  add("size", [["Width", metres(s.width)], ["depth", metres(s.depth)], ["height", metres(s.height)],
    ["audience", s.audienceCapacity ? `${s.audienceCapacity} people` : undefined], ["density", d.density]]);
  add("materials", [["Main materials", d.materials?.primary], ["secondary materials", d.materials?.secondary], ["accents", d.materials?.accents], ["sustainable materials", d.materials?.sustainability]]);
  add("lighting", [["Lighting", d.lighting?.type], ["light level", d.lighting?.intensity], ["time", d.lighting?.time], ["light mood", d.mood]]);
  add("camera", [["Camera", d.cameraView]]);
  add("colour", [["Colours", d.colorPalette], ["colour mood", d.colorMood]]);
  add("subcategory", [["Kind of project", d.subcategory]]);

  const all = oneLine(project.instructions ?? ""), letters = Array.from(all), read = letters.slice(0, INSTRUCTIONS_READ);
  if (read.length) lines.push(`Project instructions: ${read.join("")}`);
  return { context: lines.join("\n"), applied: { parameters, instructions: read.length ? { read: read.length, of: letters.length } : null } };
}

/** The same in words, for the reply. */
export function describeApplied({ parameters, instructions }: AppliedInputs): string {
  const used = [...parameters, ...(instructions ? ["instructions"] : [])];
  if (!used.length) return "This project has no saved parameters or instructions, so only your message was used.";
  const list = used.length > 1 ? `${used.slice(0, -1).join(", ")} and ${used[used.length - 1]}` : used[0];
  const cut = instructions && instructions.read < instructions.of
    ? ` Only the first ${instructions.read} of ${instructions.of.toLocaleString("en")} characters of the instructions were read.` : "";
  return `It also used this project's saved ${list}.${cut}`;
}
