/**
 * Reads a written request by the fixed rules in requestGrammar.ts: no model, no
 * price, nothing saved. The answer is a checked proposal, one question, or what
 * can be asked here. A request that is not read is never guessed at.
 */
import { sceneListing, type ToolCall } from "../../shared/scene-tools";
import { CAD_KIND } from "../../shared/native-cad/saved";
import type { Scene } from "../../shared/scene";
import { ASKED, bare, readRequest, type RequestQuestion, type RequestReading } from "./requestGrammar";
import type { Ambiguity, PlanRow } from "./sceneCommands";

const NOT_READ = "I can't read that yet. I can change the width, depth, position, turn or material of an object you name.";
const CAD_SIZE = "That is a CAD part. Change its size with the CAD tools in the inspector.";

export interface RuleProposal {
  reader: "rules";
  rows: PlanRow[];
  discarded: number;
  /** Why there is nothing to apply: a fixed code, and null when there are rows. */
  reason: RequestQuestion | "cad-part" | "not-read" | null;
  /** Fixed wording for `reason`. */
  message: string | null;
  /** For a request that was not read: requests on this scene's own objects that do work now. */
  examples: string[];
}
type Plan = (calls: ToolCall[], ambiguity: Ambiguity | null) => { rows: PlanRow[]; discarded: number };

const EXAMPLES = [
  (name: string) => `make ${name} 20 cm wider`,
  (name: string) => `move ${name} 50 cm stage left`,
  (name: string) => `turn ${name} by 45 degrees clockwise`,
];
/** Each try checks the whole scene, so only the first few objects are tried. */
const EXAMPLE_OBJECTS = 6;

export function readByRules(scene: Scene, request: string, picks: string[], plan: Plan): RuleProposal {
  const listing = sceneListing(scene.objects);
  const picked = listing.filter((o) => picks.includes(o.id));
  // Of several objects with one name, the picked one is meant.
  const objects = listing.filter((o) => picks.includes(o.id) || !picked.some((p) => bare(p.name) === bare(o.name)));
  const read = (text: string): RequestReading => {
    const reading = readRequest(text, objects, picks);
    if (reading.kind !== "which") return reading;
    // Having something selected does not question a name that is exact without it.
    const named = readRequest(text, objects, []);
    return named.kind === "edit" || named.kind === "which" ? named : reading;
  };
  const cadSize = ({ input }: ToolCall) => "size" in input && scene.objects.some((o) => o.id === input.id && o.kind === CAD_KIND);
  const none = (reason: RuleProposal["reason"], message: string, examples: string[] = []): RuleProposal =>
    ({ reader: "rules", rows: [], discarded: 0, reason, message, examples });

  const reading = read(request);
  if (reading.kind === "ask") return none(reading.about, ASKED[reading.about]);
  // The scene refuses this on Apply, so it is not offered first.
  if (reading.kind === "edit" && cadSize(reading.call)) return none("cad-part", CAD_SIZE);
  if (reading.kind !== "none")
    return {
      reader: "rules", reason: null, message: null, examples: [],
      ...(reading.kind === "edit" ? plan([reading.call], null) : plan([], { phrase: reading.phrase, candidates: reading.ids })),
    };

  const works = (text: string) => {
    const example = read(text);
    return example.kind === "edit" && !cadSize(example.call) && plan([example.call], null).rows[0]?.kind === "operation";
  };
  const free = [...picked, ...objects.filter((o) => !picks.includes(o.id))].filter((o) => !o.locked).slice(0, EXAMPLE_OBJECTS);
  const examples = EXAMPLES.flatMap((write, i) => {
    // Start each at another object, so the examples do not all name the first.
    const from = i % Math.max(free.length, 1);
    return [...free.slice(from), ...free.slice(0, from)].map((o) => write(o.name)).find(works) ?? [];
  });
  return none("not-read", NOT_READ, examples);
}
