/**
 * Reads a written request by the fixed rules in requestGrammar.ts: no model, no
 * price, nothing saved. The answer is a checked proposal, one question, or what
 * can be asked here. A request that is not read is never guessed at.
 */
import { sceneListing, type ToolCall } from "../../shared/scene-tools";
import { CAD_KIND } from "../../shared/native-cad/saved";
import type { Scene } from "../../shared/scene";
import { ASKED, bare, plain, readRequest, type RequestQuestion, type RequestReading } from "./requestGrammar";
import type { Ambiguity, PlanRow } from "./sceneCommands";

/** What can be asked for: said when a request is not read, and when somebody asks. */
export const CHANGES = "I can change the width, depth, position, turn or material of an object you name.";
const NOT_READ = `I can't read that yet. ${CHANGES}`;
const SAME_NAME = "Several objects share that name, so this cannot tell which one is meant. Rename one, or change it in the inspector.";
const CAD_SIZE = "That is a CAD part. Change its size with the CAD tools in the inspector.";

export interface RuleProposal {
  reader: "rules";
  rows: PlanRow[];
  discarded: number;
  /** Why there is nothing to apply: a fixed code, and null when there are rows. */
  reason: RequestQuestion | "cad-part" | "same-name" | "not-read" | null;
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

/** `mentions` are picked in the text or answer "which one?", so they outrank `selection`. */
export function readByRules(scene: Scene, request: string, mentions: string[], selection: string[], plan: Plan): RuleProposal {
  const listing = sceneListing(scene.objects);
  const picks = mentions.length ? mentions : selection;
  const picked = listing.filter((o) => picks.includes(o.id));
  const mentioned = listing.filter((o) => mentions.includes(o.id));
  // In "put it 1 m upstage of the column", a picked column is the column, so "it" is still the selection.
  const words = ` ${plain(request)} `;
  const unnamed = mentioned.filter((o) => !words.includes(` ${bare(o.name)} `)).map((o) => o.id);
  const it = unnamed.length ? unnamed : selection;
  const read = (text: string): RequestReading => {
    const reading = readRequest(text, listing, it, picks);
    if (reading.kind !== "which") return reading;
    // Having something selected does not question a name that is exact without it.
    const named = readRequest(text, listing, [], picks);
    return named.kind === "none" || (named.kind === "ask" && named.about === "unknown-object") ? reading : named;
  };
  const cadSize = ({ input }: ToolCall) => "size" in input && scene.objects.some((o) => o.id === input.id && o.kind === CAD_KIND);
  const none = (reason: RuleProposal["reason"], message: string, examples: string[] = []): RuleProposal =>
    ({ reader: "rules", rows: [], discarded: 0, reason, message, examples });

  const reading = read(request);
  if (reading.kind === "ask") return none(reading.about, ASKED[reading.about]);
  // One of that name was already picked, and it is still not clear: the same choice again would never end.
  if (reading.kind === "which" && mentioned.some((m) => listing.every((o) => !reading.ids.includes(o.id) || bare(o.name) === bare(m.name))))
    return none("same-name", SAME_NAME);
  // The scene refuses this on Apply, so it is not offered first.
  if (reading.kind === "edit" && [reading.call, ...(reading.more ?? [])].some(cadSize)) return none("cad-part", CAD_SIZE);
  if (reading.kind !== "none")
    return {
      reader: "rules", reason: null, message: null, examples: [],
      ...(reading.kind === "edit" ? plan([reading.call, ...(reading.more ?? [])], null) : plan([], { phrase: reading.phrase, candidates: reading.ids })),
    };

  const works = (text: string) => {
    const example = read(text);
    return example.kind === "edit" && !cadSize(example.call) && plan([example.call], null).rows[0]?.kind === "operation";
  };
  const free = [...picked, ...listing.filter((o) => !picks.includes(o.id))].filter((o) => !o.locked).slice(0, EXAMPLE_OBJECTS);
  const examples = EXAMPLES.flatMap((write, i) => {
    // Start each at another object, so the examples do not all name the first.
    const from = i % Math.max(free.length, 1);
    return [...free.slice(from), ...free.slice(0, from)].map((o) => write(o.name)).find(works) ?? [];
  });
  return none("not-read", NOT_READ, examples);
}
