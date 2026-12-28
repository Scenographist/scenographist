/**
 * Reads what a request asks for (#1213). Rules, not a model: the same text and
 * scene always give the same answer, and it works with no model set up.
 *
 * It never guesses. A word with two meanings, a condition it cannot read or a
 * value nobody gave comes back as a question with fixed codes, so that no
 * request text is kept in them.
 */
import { readLength } from "../../shared/spatial-meaning";
import { FAMILIES, PLAN_CONTRACT, stepSeed, type Family, type GenerationPlan, type PlanStep, type Slot } from "../../shared/generation-plan";
import { sha256Hex } from "../../shared/export/take-publication";

/** What a person can ask for. "scene" is only ever a step on the way. */
export const OUTPUTS = FAMILIES.filter((f): f is Output => f !== "scene");
export type Output = Exclude<Family, "scene">;
export const ROUTE_QUESTIONS = [
  /** No output was named, or only words that could mean several. */
  "which-output",
  /** Another output is mentioned as part of the first: also make it, or only describe it? */
  "also-make",
  /** "not", "unless", "instead of", "remove": the rules only read what to make. */
  "say-only-what-to-make",
  /** It is made from a scene, and none is open. */
  "which-scene",
  "missing-unit", "ambiguous-number", "unsupported-notation",
  "missing-size", "missing-subject", "missing-duration",
] as const;
export type RouteQuestion = (typeof ROUTE_QUESTIONS)[number];
export interface AskedQuestion { code: RouteQuestion; choices: string[] }

export interface RoutingScene { id: string; revision: number; bounds: { width: number; depth: number; height: number } }
export interface RoutingInput { text: string; scene?: RoutingScene | null; references?: number; seed?: number }
export interface Routing {
  outputs: Output[];
  /** Named only to be left out: "no sound". */
  excluded: Output[];
  questions: AskedQuestion[];
  /** Null when what to make is itself the question. */
  plan: GenerationPlan | null;
}

const NOUNS: Record<Output, string> = {
  layout: "layouts?|blockouts?|floor ?plans?|set designs?|stage designs?|stages?|sets?|rooms?|booths?|exhibition stands?",
  model3d: "3-?d (?:models?|meshe?s?|assets?|objects?|props?)|mesh(?:es)?|props?",
  environment: "environments?|worlds?|surroundings|skylines?|panoramas?|hdris?",
  lighting: "lighting(?: plans?| designs?| plots?)?|light plots?|materials and lighting",
  still: "images?|pictures?|stills?|photos?|photographs?|concept art|illustrations?|moodboards?|still renders?|renderings?",
  video: "videos?|animations?|clips?|movies?|fly-?throughs?|walk-?throughs?|turntables?",
  audio: "soundscapes?|sounds?|sound ?effects?|music|audio|voice-?overs?|narrations?|ambiences?",
  delivery: "export packages?|exports?|pdfs?|drawing sets?|delivery packages?",
};
const ANY = new RegExp(`(?<![\\p{L}\\p{N}-])(?:${OUTPUTS.map((o) => `(?<${o}>${NOUNS[o]})`).join("|")}|(?<unclear>renders?|models?|scenes?|visuals?|designs?))(?![\\p{L}\\p{N}])`, "giu");
/** A word with two readings, and the outputs it can mean. */
const UNCLEAR: Record<string, Output[]> = {
  render: ["still", "video"], model: ["model3d", "layout"], scene: ["layout", "environment"], visual: ["still", "video"], design: ["layout", "still"],
};
/** What follows these describes the subject: "an image of a stage" asks for an image. */
const SUBJECT = /(?<![\p{L}\p{N}])(?:of|showing|depicting|about|for|from|in|on|at|inside|like|based on|where|that|which)(?![\p{L}\p{N}])/iu;
const WITH = /(?<![\p{L}\p{N}])(?:with|including|featuring)(?![\p{L}\p{N}])/iu;
const CONDITION = /(?<![\p{L}\p{N}])(?:not|never|don['\u2019]?t|do not|doesn['\u2019]?t|unless|instead|rather than|except|avoid|if|maybe|(?:delet|remov|eras)(?:es?|ed|ing)|cancel(?:s|l?ed|l?ing)?|discard(?:s|ed|ing)?|omit(?:s|ted|ting)?|exclud(?:es?|ed|ing)|skip(?:s|ped|ping)?|undo|hide|get rid of|(?:take|leave) (?:out|away))(?![\p{L}\p{N}])/iu;
const EXCLUDE = /(?<![\p{L}\p{N}])(?:no|without(?: any)?)\s+(?:\p{L}+\s+)?$/iu;
const STYLE = new RegExp(
  `(?<![\\p{L}\\p{N}])(${"art deco|art nouveau|baroque|brutalist|classical|futuristic|gothic|industrial|minimal|minimalist|modern|neon|noir|photorealistic|realistic|romantic|rustic|surreal|vintage|watercolou?r|victorian|warm|cold|dark|bright|moody|pastel|monochrome"})(?![\\p{L}\\p{N}])`, "giu");
const DEFAULT_HEIGHT = 6;

interface Found { outputs: Output[]; excluded: Output[]; extra: Output[]; unclear: string[] }

function readOutputs(text: string): Found {
  const found: Found = { outputs: [], excluded: [], extra: [], unclear: [] };
  const add = (list: Output[], o: Output) => { if (!list.includes(o)) list.push(o); };
  // "Design a stage" and "I want you to design a stage" use the verb; "a design" is the unclear noun.
  text = text.replace(/(?<![\p{L}\p{N}])design (?=(?:me |us )?(?:an?|the|my|our|some|\d)(?![\p{L}]))/giu, "make ");
  // Within a clause the first thing named is what is asked for.
  for (const clause of text.split(/[.;:,\n]|(?<![\p{L}\p{N}])(?:and|then|plus|also|&)(?![\p{L}\p{N}])/iu)) {
    const subject = SUBJECT.exec(clause)?.index ?? Infinity, joined = WITH.exec(clause)?.index ?? Infinity;
    let asked = false;
    for (const m of clause.matchAll(ANY)) {
      const output = OUTPUTS.find((o) => m.groups![o]);
      const at = m.index!;
      if (output && EXCLUDE.test(clause.slice(0, at))) { add(found.excluded, output); continue; }
      if (at > subject) continue;
      if (at > joined) { if (output) add(found.extra, output); continue; }
      // "a set design" is one thing: a later noun of the same clause completes the first.
      if (asked) continue;
      asked = true;
      if (output) add(found.outputs, output);
      else found.unclear.push(m.groups!.unclear.toLowerCase().replace(/s$/, ""));
    }
  }
  // "a stage and a render of the scene": naming one clearly does not explain the other.
  found.extra = found.extra.filter((o) => !found.outputs.includes(o) && !found.excluded.includes(o));
  return found;
}

const NUMBER = String.raw`\d+(?:[.,]\d+)?`, UNIT = String.raw`(?:mm|cm|m|metres?|meters?|ft|feet|in|inches)`;
const SIZE = new RegExp(String.raw`(${NUMBER})\s*(${UNIT})?\s*(?:x|\u00d7|by)\s*(${NUMBER})\s*(${UNIT})?(?:\s*(?:x|\u00d7|by)\s*(${NUMBER})\s*(${UNIT})?)?(?![\p{L}\p{N}])`, "iu");
/** A height said right after the size belongs to it: "12 x 8 m and 5 m high". Anywhere else it may be a wall's. */
const THEN_HIGH = new RegExp(String.raw`^\s*,?\s*(?:and\s+|with\s+)?(?:(${NUMBER})[\s-]*(${UNIT})?[\s-]*(?:high|tall|in height)|(?:a\s+)?height\s+(?:of\s+)?(${NUMBER})\s*(${UNIT})?)(?=\s*(?:$|[.;,]|(?:and|with|then|plus)\s))`, "iu");
const HEIGHT = new RegExp(String.raw`(?:\d|(?<![\p{L}\p{N}])${UNIT})[\s-]*(?:high|tall)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])height(?![\p{L}\p{N}])`, "iu");
/** The height is null when none was given, and "unclear" when one was but not what it is the height of. */
type Size = { width: number; depth: number; height: number | "unclear" | null };
function readSize(text: string): Size | "missing-unit" | "ambiguous-number" | "unsupported-notation" | null {
  const m = SIZE.exec(text);
  if (!m) return null;
  const numbers = [m[1], m[3], m[5]].filter(Boolean), units = [m[2], m[4], m[6]];
  // "12 x 8 m" gives one unit for all; "12 ft x 8" does not say what the 8 is.
  const last = units[numbers.length - 1];
  const read: number[] = [];
  for (const [i, n] of numbers.entries()) {
    const length = readLength({ text: `${n} ${units[i] ?? last ?? ""}`.trim(), locale: "en" });
    if (!length.ok) return length.reason === "ambiguous-number" || length.reason === "missing-unit" ? length.reason : "unsupported-notation";
    read.push(length.metres);
  }
  let height: Size["height"] = read[2] ?? null;
  if (height === null) {
    const high = THEN_HIGH.exec(text.slice(m.index + m[0].length));
    if (high) {
      const length = readLength({ text: `${high[1] ?? high[3]} ${high[2] ?? high[4] ?? ""}`.trim(), locale: "en" });
      if (!length.ok) return length.reason === "ambiguous-number" || length.reason === "missing-unit" ? length.reason : "unsupported-notation";
      read.push(height = length.metres);
    } else if (HEIGHT.test(text)) height = "unclear";
  }
  return read.every((v) => v > 0) ? { width: read[0], depth: read[1], height } : "unsupported-notation";
}
function readSeconds(text: string): number | null {
  const all = [...text.matchAll(/(?<![\p{L}\p{N}.,])(\d+(?:\.\d+)?)[\s-]*(seconds?|secs?|s|minutes?|mins?)(?![\p{L}\p{N}])/giu)];
  if (all.length !== 1) return null;
  const seconds = Number(all[0][1]) * (/^m/i.test(all[0][2]) ? 60 : 1);
  return seconds > 0 && seconds <= 3600 ? seconds : null;
}
/** "a 3D model of a brass lamp, and …" is about a brass lamp. */
function readSubject(text: string, noun: string): string | null {
  const m = new RegExp(`(?<![\\p{L}\\p{N}-])(?:${noun})\\s+(?:of|for|showing)\\s+([^.;,\\n]+?)(?=\\s+(?:and|then|with|without|plus)\\s|[.;,\\n]|$)`, "iu").exec(text);
  return m?.[1].trim().slice(0, 500) || null;
}

const given = (name: string, value: string | number): Slot => ({ name, value, source: "supplied" });
const open = (name: string): Slot => ({ name, value: null, source: "unresolved" });

/** Which outputs a text asks for, what is missing, and the plan that follows. */
export async function routeRequest(input: RoutingInput): Promise<Routing> {
  const text = input.text.normalize("NFC").replace(/\s+/g, " ").trim();
  const found = readOutputs(text);
  const { outputs, excluded } = found;
  const questions: AskedQuestion[] = [];
  const ask = (code: RouteQuestion, choices: string[] = []) => { if (!questions.some((q) => q.code === code)) questions.push({ code, choices }); };

  if (CONDITION.test(text)) ask("say-only-what-to-make");
  if (found.unclear.length || !outputs.length) {
    const meant = [...new Set(found.unclear.flatMap((w) => UNCLEAR[w]))].filter((o) => !excluded.includes(o) && !outputs.includes(o));
    if (meant.length || !outputs.length) ask("which-output", meant.length ? meant : [...OUTPUTS]);
  }
  if (found.extra.length) ask("also-make", found.extra);
  // Until it is known what to make, there is nothing to plan.
  if (questions.length) return { outputs, excluded, questions, plan: null };

  outputs.sort((a, b) => FAMILIES.indexOf(a) - FAMILIES.indexOf(b));
  const makesScene = outputs.includes("layout");
  const needsScene = outputs.some((o) => o === "lighting" || o === "still" || o === "video" || o === "delivery");
  if (needsScene && !makesScene && !input.scene) ask("which-scene", ["layout"]);

  const steps: Omit<PlanStep, "seed">[] = [];
  const add = (family: Family, slots: Slot[], needs: Family[]) =>
    steps.push({ id: family, family, slots, inputs: [], dependsOn: steps.filter((s) => needs.includes(s.family)).map((s) => s.id) });
  if (makesScene) {
    const size = readSize(text);
    if (typeof size === "string") ask(size);
    else if (!size || size.height === "unclear") ask("missing-size");
    const known = size && typeof size !== "string" ? size : null;
    add("layout", known
      ? [given("width", known.width), given("depth", known.depth), known.height === "unclear" ? open("height") : known.height ? given("height", known.height) : { name: "height", value: DEFAULT_HEIGHT, source: "assumed" }]
      : [open("width"), open("depth"), open("height")], []);
    // The layout is only a proposal; the scene is what the person accepts from it.
    add("scene", [], ["layout"]);
  }
  const ofScene: Slot[] = makesScene ? [] : input.scene
    ? [{ name: "scene", value: input.scene.id, source: "suggested" }]
    : [open("scene")];
  const length = (): Slot => {
    const seconds = readSeconds(text);
    if (seconds === null) { ask("missing-duration"); return open("seconds"); }
    return given("seconds", seconds);
  };
  const about = (family: "model3d" | "environment", references: boolean): Slot => {
    const subject = readSubject(text, NOUNS[family]);
    if (subject) return given("subject", subject);
    if (references && input.references) return given("subject", "reference");
    ask("missing-subject", [family]);
    return open("subject");
  };
  for (const output of outputs) {
    if (output === "model3d") add("model3d", [about("model3d", true)], ["scene"]);
    if (output === "environment") add("environment", [about("environment", true)], ["scene"]);
    if (output === "lighting") add("lighting", ofScene, ["scene"]);
    if (output === "still") add("still", ofScene, ["scene", "model3d", "environment", "lighting"]);
    if (output === "video") add("video", [...ofScene, length()], ["scene", "model3d", "environment", "lighting", "still"]);
    if (output === "audio") add("audio", [length()], ["scene", "video"]);
    if (output === "delivery") add("delivery", ofScene, ["scene", "model3d", "environment", "lighting", "still", "video", "audio"]);
  }

  const requestDigest = await sha256Hex(text);
  const masterSeed = input.seed ?? (parseInt(requestDigest.slice(0, 8), 16) & 0x7fffffff);
  const plan: GenerationPlan = {
    contract: PLAN_CONTRACT,
    requestDigest,
    scene: input.scene ? { id: input.scene.id, revision: input.scene.revision } : null,
    style: { words: [...new Set([...text.matchAll(STYLE)].map((m) => m[1].toLowerCase()))].sort().slice(0, 20) },
    masterSeed,
    steps: await Promise.all(steps.map(async (s) => ({ ...s, seed: await stepSeed(masterSeed, s.id) }))),
  };
  return { outputs, excluded, questions, plan };
}
