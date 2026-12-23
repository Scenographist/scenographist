/**
 * Reads one short English edit request (#553). Rules, not a model.
 *
 * A request is one whole sentence of a known form or it is nothing: negation,
 * a second instruction or an extra condition never matches. Objects are named
 * exactly. Lengths go through `readLength` and world directions follow
 * `spatial-meaning`, so a request means what the same manual edit means.
 */
import { readLength } from "../../shared/spatial-meaning";

/** Why the designer has to say more. Fixed codes, so no request text is stored. */
export const QUESTIONS = [
  "missing-unit", "ambiguous-number", "unsupported-notation", "negative-number", "unknown-object",
  "unknown-observer", "unknown-measure", "unknown-turn", "protected", "no-line-between",
] as const;
export type RequestQuestion = (typeof QUESTIONS)[number];

export interface ListedObject {
  id: string; name: string; locked: boolean;
  position: { x: number; y: number; z: number };
  size: { width: number; depth: number; height: number };
  rotation: { x: number; y: number; z: number };
}
type Call = { tool: "resize" | "move" | "rotate" | "set material"; input: Record<string, unknown> };
export type RequestReading =
  | { kind: "none" }
  | { kind: "ask"; about: RequestQuestion }
  | { kind: "which"; phrase: string; ids: string[] }
  | { kind: "edit"; call: Call };

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const bare = (phrase: string) => plain(phrase).replace(/^(?:the|this|that|a|an|my|our) (?=.)/, "");
const pointing = new Set(["it", "this", "that", "selection", "selected object"]);
const nano = (value: number) => Math.round(value * 1e9) / 1e9 || 0;

type Size = "width" | "depth" | "height";
const sizeOf: Record<string, Size> = { wide: "width", width: "width", deep: "depth", depth: "depth", high: "height", tall: "height", height: "height" };
/** Screen words with no viewer are a question. "Stage" is the performer's side and "house" the audience's. */
const worldOf: Record<string, { x?: number; y?: number; z?: number }> = {
  upstage: { z: -1 }, downstage: { z: 1 }, up: { y: 1 }, down: { y: -1 },
  "stage left": { x: 1 }, "stage right": { x: -1 }, "house left": { x: -1 }, "house right": { x: 1 },
};

/** Every way to cut "<object> <number…>" in two, so "wall 2 1.5 m" can still name "Wall 2". */
function cuts(text: string): [string, string][] {
  const found: [string, string][] = [];
  for (const m of text.matchAll(/\s+(?=[-+\u2212]?[\d.])/g)) found.push([text.slice(0, m.index), text.slice(m.index! + m[0].length)]);
  return found;
}

export function readRequest(request: string, objects: ListedObject[], selection: string[]): RequestReading {
  const text = request.trim().replace(/\s+/g, " ").replace(/^please /i, "").replace(/[.!]$/, "").trim();
  const picked = objects.filter((o) => selection.includes(o.id));
  const named = (phrase: string) => objects.filter((o) => bare(o.name) !== "" && bare(o.name) === bare(phrase));

  /** One object, or the reading that asks for it. Naming one object while others are picked is a question. */
  const target = (phrase: string): { object: ListedObject } | RequestReading => {
    const byName = named(phrase);
    const points = !byName.length && pointing.has(plain(phrase));
    if (!byName.length && !(points && picked.length)) return { kind: "ask", about: "unknown-object" };
    const both = byName.filter((o) => picked.includes(o));
    const options = both.length ? both : [...byName, ...picked];
    return options.length === 1 ? { object: options[0] } : { kind: "which", phrase: phrase.slice(0, 200), ids: options.slice(0, 20).map((o) => o.id) };
  };
  const length = (written: string): number | RequestReading => {
    const read = readLength({ text: written.slice(0, 140), locale: "en" });
    if (!read.ok) return { kind: "ask", about: read.reason };
    // "-1 m upstage" may be a slip or may mean downstage.
    return read.metres < 0 ? { kind: "ask", about: "negative-number" } : read.metres;
  };
  /** The object and length in "<object> <length>", trying the cut that names an object first. */
  const measured = (rest: string, use: (object: ListedObject, metres: number) => RequestReading): RequestReading => {
    const options = cuts(rest);
    if (!options.length) return { kind: "none" };
    const [phrase, written] = options.find(([p]) => named(p).length) ?? options.find(([p]) => pointing.has(plain(p))) ?? options[0];
    return apply(phrase, written, use);
  };
  const apply = (phrase: string, written: string, use: (object: ListedObject, metres: number) => RequestReading): RequestReading => {
    const found = target(phrase);
    if (!("object" in found)) return found;
    const metres = length(written);
    return typeof metres === "number" ? use(found.object, metres) : metres;
  };
  const resize = ({ id, size }: ListedObject, dimension: Size, value: number): RequestReading =>
    ({ kind: "edit", call: { tool: "resize", input: { id, size: { ...size, [dimension]: nano(value) } } } });
  const move = ({ id, position }: ListedObject, by: { x?: number; y?: number; z?: number }): RequestReading =>
    ({ kind: "edit", call: { tool: "move", input: { id, position: {
      x: nano(position.x + (by.x ?? 0)), y: nano(position.y + (by.y ?? 0)), z: nano(position.z + (by.z ?? 0)) } } } });

  let m: RegExpExecArray | null;

  if ((m = /^(widen|narrow|raise|lower) (.+) by (.+)$/i.exec(text))) {
    const verb = m[1].toLowerCase(), sign = verb === "narrow" || verb === "lower" ? -1 : 1;
    return apply(m[2], m[3], (o, metres) =>
      verb === "widen" || verb === "narrow" ? resize(o, "width", o.size.width + sign * metres) : move(o, { y: sign * metres }));
  }
  if ((m = /^(?:make|set) (.+) (wide|deep|high|tall)$/i.exec(text))) {
    const dimension = sizeOf[m[2].toLowerCase()];
    return measured(m[1], (o, metres) => resize(o, dimension, metres));
  }
  if ((m = /^(?:set|change) the (width|depth|height) of (.+) to (.+)$/i.exec(text))) {
    const dimension = sizeOf[m[1].toLowerCase()];
    return apply(m[2], m[3], (o, metres) => resize(o, dimension, metres));
  }
  if ((m = /^move (.+?) (?:to )?(?:the )?((?:stage |house )?(?:left|right)|upstage|downstage|up|down)$/i.exec(text))) {
    const world = worldOf[m[2].toLowerCase()];
    return measured(m[1], (o, metres) => !world ? { kind: "ask", about: "unknown-observer" }
      : move(o, { x: (world.x ?? 0) * metres, y: (world.y ?? 0) * metres, z: (world.z ?? 0) * metres }));
  }
  if ((m = /^(?:put|place|set|move) (.+?) and (.+) apart(, cent(?:re|er) to cent(?:re|er)| between cent(?:re|er)s)?$/i.exec(text))) {
    const centres = !!m[3], first = named(m[1]), option = cuts(m[2]).find(([p]) => named(p).length) ?? cuts(m[2])[0];
    if (!option) return { kind: "none" };
    const second = named(option[0]);
    if (!first.length || !second.length) return { kind: "ask", about: "unknown-object" };
    if (first.length > 1 || second.length > 1 || first[0] === second[0])
      return { kind: "which", phrase: text.slice(0, 200), ids: [...new Set([...first, ...second].map((o) => o.id))].slice(0, 20) };
    const pair = [first[0], second[0]], mine = picked.length ? pair.filter((o) => picked.includes(o)) : pair;
    if (!mine.length) return { kind: "which", phrase: text.slice(0, 200), ids: [...pair, ...picked].slice(0, 20).map((o) => o.id) };
    const metres = length(option[1]);
    if (typeof metres !== "number") return metres;
    // "5 m apart" may mean the clear space between them.
    if (!centres) return { kind: "ask", about: "unknown-measure" };
    const mover = mine.find((o) => !o.locked);
    if (!mover) return { kind: "ask", about: "protected" };
    // Slide the first free object along the line the two already make on the floor.
    const still = pair.find((o) => o !== mover)!, dx = mover.position.x - still.position.x, dz = mover.position.z - still.position.z;
    const flat = Math.hypot(dx, dz), rise = mover.position.y - still.position.y, reach = Math.sqrt(metres ** 2 - rise ** 2);
    if (flat < 1e-6 || !(reach > 0)) return { kind: "ask", about: "no-line-between" };
    const k = reach / flat - 1;
    return move(mover, { x: dx * k, z: dz * k });
  }
  if ((m = /^(?:turn|rotate) (.+?) (to|by) (.+)$/i.exec(text))) {
    const found = target(m[1]);
    if (!("object" in found)) return found;
    const { object } = found;
    const angle = /^(-?\d+(?:\.\d+)?) ?(°|deg|degrees?)?( clockwise| anticlockwise| counterclockwise)?$/i.exec(m[3]);
    if (!angle) return { kind: "none" };
    if (!angle[2]) return { kind: "ask", about: "missing-unit" };
    const value = Number(angle[1]), by = m[2].toLowerCase() === "by", way = angle[3]?.trim().toLowerCase();
    // A heading has no way round, and a turn needs one.
    if (by ? !way || value < 0 : !!way) return { kind: "ask", about: "unknown-turn" };
    // Seen from above, a positive yaw is anticlockwise.
    const y = by ? object.rotation.y + (way === "clockwise" ? -value : value) : value;
    return { kind: "edit", call: { tool: "rotate", input: { id: object.id, rotation: { ...object.rotation, y: nano(y) } } } };
  }
  if ((m = /^finish (.+) in ([\p{L}-]+(?: [\p{L}-]+){0,2})$/iu.exec(text) ?? /^set the material of (.+) to ([\p{L}-]+(?: [\p{L}-]+){0,2})$/iu.exec(text))) {
    // A comparison, a choice or a second clause is not the name of a material.
    if (/\b(?:the|a|an|same|as|like|and|or|but|not|than|then|with|without|if|something|anything|any|its|it|time)\b/i.test(m[2])) return { kind: "none" };
    const found = target(m[1]);
    return !("object" in found) ? found : { kind: "edit", call: { tool: "set material", input: { id: found.object.id, material: m[2].toLowerCase() } } };
  }
  return { kind: "none" };
}
