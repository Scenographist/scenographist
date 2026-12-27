/**
 * Reads one short English edit request (#553). Rules, not a model.
 *
 * A request is one whole sentence of a known form or it is nothing: negation,
 * a second instruction or an extra condition never matches. Objects are named
 * exactly. Lengths go through `readLength` and world directions follow
 * `spatial-meaning`, so a request means what the same manual edit means.
 */
import { offsetPosition, readLength, type Direction, type Observer } from "../../shared/spatial-meaning";

/** Why the designer has to say more. Fixed codes, so no request text is stored. */
export const QUESTIONS = [
  "missing-unit", "ambiguous-number", "unsupported-notation", "negative-number", "unknown-object",
  "unknown-observer", "unknown-measure", "unknown-turn", "unknown-material", "height-and-base", "protected", "no-line-between",
  "ambiguous-direction", "tilted-object", "gap-needs-straight-axis", "contradiction", "tilted-subject", "same-object",
] as const;
export type RequestQuestion = (typeof QUESTIONS)[number];
/** Fixed wording for each question, so an answer never repeats the request. */
export const ASKED: Record<RequestQuestion, string> = {
  "missing-unit": "Which unit is the number in? For example 2 m or 200 cm.",
  "ambiguous-number": "The number can be read two ways. Write it with a decimal point and no other separator.",
  "unsupported-notation": "The size could not be read. Write it as 2 m, 200 cm or 6 ft 6 in.",
  "negative-number": "The distance is negative. Use a positive number and name the direction.",
  "unknown-object": "No object in this scene has that exact name. Pick it, or use its name.",
  "unknown-observer": "Whose left or right? Say stage left, stage right, house left or house right.",
  "unknown-measure": "Between centres, or the clear space between them? Add “centre to centre”, or set the gap directly.",
  "unknown-turn": "Which way round? Say clockwise or anticlockwise, or give the heading to turn to.",
  "unknown-material": "That is not a material this can read. Use a plain name such as brushed steel or birch plywood, or set it in the inspector.",
  "height-and-base": "A new height also has to move the object to keep its base in place, and this cannot do both. Set the height in the inspector.",
  protected: "These objects are locked. Unlock one to move it.",
  "no-line-between": "These objects cannot be set that far apart by sliding one along the floor. Move one directly.",
  "ambiguous-direction": "In front and behind depend on where the viewer stands. Say upstage or downstage.",
  "tilted-object": "That object is tilted, so its own sides are not level. Use upstage, downstage, stage left or stage right.",
  "gap-needs-straight-axis": "That object is turned, so a clear gap cannot be measured in this direction. Measure centre to centre.",
  "tilted-subject": "That object is tilted, so this would also move its base or lean it another way. Change it in the inspector.",
  "same-object": "That measures an object from itself. Name another object to measure from, or move it directly.",
  contradiction: "That does not agree with the current size. Say only the size you want, for example make it 2 m wide.",
};

export interface ListedObject {
  id: string; name: string; locked: boolean;
  position: { x: number; y: number; z: number };
  size: { width: number; depth: number; height: number };
  rotation: { x: number; y: number; z: number };
  material?: string | null;
}
type Call = { tool: "resize" | "move" | "rotate" | "set material"; input: Record<string, unknown> };
export type RequestReading =
  | { kind: "none" }
  | { kind: "ask"; about: RequestQuestion }
  | { kind: "which"; phrase: string; ids: string[] }
  | { kind: "edit"; call: Call };

export const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** An object name as the rules compare it: "The Throne" and "throne" are one name. */
export const bare = (phrase: string) => plain(phrase).replace(/^(?:the|this|that|a|an|my|our) (?=.)/, "");
const pointing = new Set(["it", "this", "that", "selection", "selected object"]);
const nano = (value: number) => Math.round(value * 1e9) / 1e9 || 0;

type Size = "width" | "depth" | "height";
const sizeOf: Record<string, Size> = { wide: "width", width: "width", deep: "depth", depth: "depth", high: "height", tall: "height", height: "height" };
/** Screen words with no viewer are a question. "Stage" is the performer's side and "house" the audience's. */
const worldOf: Record<string, { x?: number; y?: number; z?: number }> = {
  upstage: { z: -1 }, downstage: { z: 1 }, up: { y: 1 }, down: { y: -1 },
  "stage left": { x: 1 }, "stage right": { x: -1 }, "house left": { x: -1 }, "house right": { x: 1 },
};

/**
 * A material is named by one of these nouns, with any of these words before it, or
 * exactly as one already in the scene. Everything else is a question, because
 * "no paint" and "red instead" have the same form as "matt paint".
 */
const materialNouns = new Set(("acrylic aluminium aluminum bamboo birch brass brick bronze canvas carpet ceramic chrome clay concrete copper cork cotton ebony "
  + "fabric felt glass gold granite iron laminate lacquer leather linen linoleum mahogany marble mdf metal mirror oak paint paper pine plaster plastic plywood "
  + "polycarbonate rubber sand sandstone silk silver slate steel stone terracotta timber velvet vinyl walnut wood wool").split(" "));
const materialWords = new Set([...Array.from(materialNouns), ...("aged antique black blue bright brown brushed clear cold corrugated corten cream crimson dark frosted "
  + "galvanised galvanized gloss glossy green grey gray honed light matt matte mild natural navy orange painted patinated pink polished purple raw reclaimed red rough "
  + "rusted rusty satin smooth stained stainless tempered tinted translucent transparent varnished warm weathered white yellow").split(" ")]);
const namesMaterial = (text: string, objects: ListedObject[]) => {
  const words = text.toLowerCase().split(/[ -]/);
  return objects.some((o) => o.material?.toLowerCase() === text.toLowerCase()) || (materialNouns.has(words.at(-1)!) && words.every((word) => materialWords.has(word)));
};

/** "of" is part of the words, so "1 m upstage" alone is still a plain move. */
const besideOf: Record<string, [Direction, Observer | null]> = {
  "left of": ["left", null], "right of": ["right", null], "stage left of": ["left", "performer"], "stage right of": ["right", "performer"],
  "house left of": ["left", "audience"], "house right of": ["right", "audience"], "upstage of": ["upstage", null], "downstage of": ["downstage", null],
  "in front of": ["front", null], behind: ["behind", null], above: ["above", null], below: ["below", null],
};
/** How the distance is measured and whose side is meant, in either order at the end of the sentence. */
const tails: [RegExp, { measure?: "centres" | "clear-gap"; observer?: Observer }][] = [
  [/,? (?:cent(?:re|er) to cent(?:re|er)|between cent(?:re|er)s)$/i, { measure: "centres" }],
  [/,? (?:edge to edge|(?:as |with )?a? ?clear gap)$/i, { measure: "clear-gap" }],
  [/,? (?:as the audience sees it|from the audience(?:'s|\u2019s) (?:side|view)|as seen (?:from|by) the audience)$/i, { observer: "audience" }],
  [/,? (?:as the performers? sees? it|from the performer(?:'s|\u2019s) (?:side|view)|as seen by the performer)$/i, { observer: "performer" }],
];

/** Every way to cut "<object> <number…>" in two, so "wall 2 1.5 m" can still name "Wall 2". */
function cuts(text: string): [string, string][] {
  const found: [string, string][] = [];
  for (const m of text.matchAll(/\s+(?=[-+\u2212]?[\d.])/g)) found.push([text.slice(0, m.index), text.slice(m.index! + m[0].length)]);
  return found;
}

const world = "(?:to )?(?:the )?(?:(?:stage |house )?(?:left|right)|upstage|downstage|up|down)";
const wider: Record<string, string> = { width: "wider", depth: "deeper", height: "taller" };
const narrower: Record<string, string> = { width: "narrower", depth: "shallower", height: "shorter" };
/**
 * Everyday wordings, each rewritten to one of the forms read below. A rewrite only
 * moves words: whatever it does not expect stays inside the object name or the number,
 * which then does not match, so "the stage should never be" cannot become an edit.
 */
const wordings: [RegExp, string | ((...found: string[]) => string)][] = [
  [/^(?:i|we)(?: want| need|(?:'d|\u2019d| would) like) (.+?) (?:to be )?(?=[-+.\d])(.+ (?:wide|deep|high|tall|wider|narrower|deeper|shallower|taller|higher))$/i, "make $1 $2"],
  [/^(.+?) (?:should|must|needs to|has to) be (?=[-+.\d])(.+ (?:wide|deep|high|tall|wider|narrower|deeper|shallower|taller|higher))$/i, "make $1 $2"],
  [/^(?:make|set|change) (.+?) to (?:be )?(?=[-+.\d])(.+ (?:wide|deep|high|tall))$/i, "make $1 $2"],
  [/^(?:make|set|change) (.+?)(?:'s|\u2019s)? (width|depth|height) (?:to )?(?=[-+.\d])(.+)$/i, "set the $2 of $1 to $3"],
  [/^make (.+?) (wider|narrower|deeper|shallower|taller|higher) by (.+)$/i, "make $1 $3 $2"],
  [/^(?:increase|extend) the (width|depth|height) of (.+) by (.+)$/i, (_, size, name, by) => `make ${name} ${by} ${wider[size.toLowerCase()]}`],
  [/^(?:reduce|decrease|cut) the (width|depth|height) of (.+) by (.+)$/i, (_, size, name, by) => `make ${name} ${by} ${narrower[size.toLowerCase()]}`],
  [/^add (.+) to the (width|depth|height) of (.+)$/i, (_, by, size, name) => `make ${name} ${by} ${wider[size.toLowerCase()]}`],
  [/^take (.+) off the (width|depth|height) of (.+)$/i, (_, by, size, name) => `make ${name} ${by} ${narrower[size.toLowerCase()]}`],
  // "Bring down" and "push up" can mean downstage and upstage, so these verbs never take up or down.
  [/^(?:shift|slide|push|pull|bring|nudge) (?!.* (?:up|down)(?: |$))(.+)$/i, "move $1"],
  [new RegExp(`^move (.+?) (${world}) (?:by )?(?=[-+.\\d])([^,]+)$`, "i"), "move $1 $3 $2"],
  [/^move (.+?) by (?=[-+.\d])(.+)$/i, "move $1 $2"],
  [/^((?:put|place|set|move|position) .+?) so (?:that )?it (?:is|sits) (?=[-+.\d])(.+)$/i, "$1 $2"],
  [/^(?:turn|rotate|spin) (.+?) (clockwise|anticlockwise|counterclockwise) (?:by )?(?=[-+.\d])(.+)$/i, "rotate $1 by $3 $2"],
  [/^(?:turn|rotate|spin) (.+?) a quarter turn (clockwise|anticlockwise|counterclockwise)$/i, "rotate $1 by 90 degrees $2"],
  [/^(?:turn|rotate|spin) (?!.* (?:to|by) )(.+?) (?=-?\d+(?:\.\d+)? ?(?:\u00b0|deg|degrees?)(?: |$))(.+)$/i, "rotate $1 by $2"],
  [/^(?:set|change) the (?:material|finish) of (.+) to (.+)$/i, "finish $1 in $2"],
  [/^make (.+) out of (.+)$/i, "finish $1 in $2"],
  [/^(.+?) (?:should|must|needs to|has to) be (?:finished in|made (?:out )?of) (.+)$/i, "finish $1 in $2"],
  [/^give (.+) an? (.+) finish$/i, "finish $1 in $2"],
];
function usual(request: string, picked: boolean): string {
  let text = request.trim().replace(/\s+/g, " ").replace(/,? (?:please|thanks|thank you)(?=[.!?]?$)/i, "");
  // A question mark is only a request after "can you"; "is the stage 2 m wide?" is not.
  const polite = /^(?:(?:can|could|would|will) you (?:please )?|please )/i.exec(text);
  if (polite) text = text.slice(polite[0].length).replace(/\?$/, "");
  text = text.replace(/[.!]$/, "").trim();
  // "Widen by 20 cm" names nothing, so it means what is picked. With nothing picked it is not read.
  if (picked) text = text.replace(/^(widen|narrow|deepen|raise|lower|turn|rotate) (?=(?:by|to) [-+.\d])/i, "$1 it ");
  for (const [words, form] of wordings) text = typeof form === "string" ? text.replace(words, form) : text.replace(words, form);
  return text;
}

/** `selection` is what "it" means. `preferred` says which of several objects with one name is meant. */
export function readRequest(request: string, objects: ListedObject[], selection: string[], preferred = selection): RequestReading {
  // One sentence. A longer text is not one, and is not worth reading word by word.
  if (request.length > 500) return { kind: "none" };
  const picked = objects.filter((o) => selection.includes(o.id));
  const text = usual(request, picked.length > 0);
  const names = new Map<string, ListedObject[]>();
  for (const o of objects) { const name = bare(o.name); if (name) names.set(name, [...(names.get(name) ?? []), o]); }
  // "the stage < 2 m": a sign left beside the number means something, so it is not dropped from the name.
  const signed = (phrase: string) => /[^\p{L}\p{N}\s)"'\u2019\u201d.,:]\s*$/u.test(phrase);
  // The command field writes a picked object as "@Name".
  const exact = (phrase: string) => phrase.trim().toLowerCase().replace(/^(?:the )?@?(?:the )?/, "");
  const named = (phrase: string) => (signed(phrase) && !objects.some((o) => exact(o.name) === exact(phrase)) ? [] : names.get(bare(phrase)) ?? []);
  const prefer = (found: ListedObject[]) => { const meant = found.filter((o) => preferred.includes(o.id)); return meant.length ? meant : found; };
  const points = (phrase: string) => !signed(phrase) && pointing.has(plain(phrase));
  const tilted = ({ rotation }: ListedObject) => rotation.x % 360 !== 0 || rotation.z % 360 !== 0;
  // "Centre stage left 1 m" may be the object Centre or the object Centre stage, and "this stage left" either too.
  const side = /(?:^| )(?:put|place|set|position|move|shift|slide|push|pull|bring|nudge) (.+?) (stage|house) (?:left|right)\b/i.exec(request.trim().replace(/\s+/g, " "));
  if (side && (/^(?:the|this|that|a|an|my|our)$/i.test(side[1]) || (named(side[1]).length && named(`${side[1]} ${side[2]}`).length)))
    return { kind: "ask", about: "unknown-observer" };

  /** One object, or the reading that asks for it. Naming one object while others are picked is a question. */
  const target = (phrase: string): { object: ListedObject } | RequestReading => {
    const byName = named(phrase);
    if (!byName.length && !(points(phrase) && picked.length)) return { kind: "ask", about: "unknown-object" };
    const both = byName.filter((o) => preferred.includes(o.id));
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
    // The longest name first, so "wall 2 2 m" is Wall 2 even when there is also a Wall.
    const options = cuts(rest).reverse();
    if (!options.length) return { kind: "none" };
    const [phrase, written] = options.find(([p]) => named(p).length) ?? options.find(([p]) => points(p)) ?? options.at(-1)!;
    // "Wall 2 1/2 in" is Wall 2 at half an inch or Wall at two and a half.
    if (options.filter(([p, l]) => named(p).length && typeof length(l) === "number").length > 1) return { kind: "ask", about: "ambiguous-number" };
    return apply(phrase, written, use);
  };
  const apply = (phrase: string, written: string, use: (object: ListedObject, metres: number) => RequestReading): RequestReading => {
    const found = target(phrase);
    if (!("object" in found)) return found;
    const metres = length(written);
    return typeof metres === "number" ? use(found.object, metres) : metres;
  };
  // A position is the centre of the box, so a new height alone would push the base into the
  // floor or lift it off. A rail row holds one operation, so it cannot also move the object.
  const sized = (object: ListedObject, to: Partial<Record<Size, number>>): RequestReading => {
    if (tilted(object)) return { kind: "ask", about: "tilted-subject" };
    if (to.height !== undefined) return { kind: "ask", about: "height-and-base" };
    if (Object.values(to).some((value) => !(value > 0))) return { kind: "ask", about: "contradiction" };
    return { kind: "edit", call: { tool: "resize", input: { id: object.id, size: { ...object.size, ...to } } } };
  };
  const resize = (object: ListedObject, dimension: Size, value: number) => sized(object, { [dimension]: nano(value) });
  const move = ({ id, position }: ListedObject, by: { x?: number; y?: number; z?: number }): RequestReading =>
    ({ kind: "edit", call: { tool: "move", input: { id, position: {
      x: nano(position.x + (by.x ?? 0)), y: nano(position.y + (by.y ?? 0)), z: nano(position.z + (by.z ?? 0)) } } } });

  let m: RegExpExecArray | null;

  if ((m = /^(widen|narrow|raise|lower) (.+) by (.+)$/i.exec(text))) {
    const verb = m[1].toLowerCase(), sign = verb === "narrow" || verb === "lower" ? -1 : 1;
    return apply(m[2], m[3], (o, metres) =>
      verb === "widen" || verb === "narrow" ? resize(o, "width", o.size.width + sign * metres) : move(o, { y: sign * metres }));
  }
  if ((m = /^(widen|narrow|deepen|(?:increase|extend|reduce|decrease|cut) the (?:width|depth|height) of) (.+) to (.+)$/i.exec(text))) {
    const verb = m[1].toLowerCase(), dimension = /depth|deepen/.test(verb) ? "depth" : /height/.test(verb) ? "height" : "width", grows = /^(?:widen|deepen|increase|extend)/.test(verb);
    // "Widen it to" something narrower contradicts itself.
    return apply(m[2], m[3], (o, metres) => (metres > o.size[dimension]) === grows ? resize(o, dimension, metres) : { kind: "ask", about: "contradiction" });
  }
  if ((m = /^(?:make|set) (.+?) (wide|deep|high|tall)(?:,? and |, )(.+?) (wide|deep|high|tall)(?:(?:,? and |, )(.+?) (wide|deep|high|tall))?$/i.exec(text))) {
    const sizes = [m[2], m[4], m[6]].filter(Boolean).map((word) => sizeOf[word.toLowerCase()]), more = [m[3], m[5]].filter(Boolean);
    // Two widths are a slip or a choice, not a size.
    if (new Set(sizes).size !== sizes.length) return { kind: "none" };
    return measured(m[1], (o, first) => {
      const size: Partial<Record<Size, number>> = { [sizes[0]]: nano(first) };
      for (const [i, written] of more.entries()) {
        const metres = length(written);
        if (typeof metres !== "number") return metres;
        size[sizes[i + 1]] = nano(metres);
      }
      return sized(o, size);
    });
  }
  if ((m = /^make (.+) (wider|narrower|deeper|shallower|taller|higher|shorter)$/i.exec(text))) {
    // "Shorter" is only made by the wordings above, for a height.
    const [dimension, sign] = ({ wider: ["width", 1], narrower: ["width", -1], deeper: ["depth", 1], shallower: ["depth", -1], taller: ["height", 1], higher: ["height", 1], shorter: ["height", -1] } as Record<string, [Size, number]>)[m[2].toLowerCase()];
    return measured(m[1], (o, metres) => resize(o, dimension, o.size[dimension] + sign * metres));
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
  if ((m = /^(?:put|place|set|move|position) (.+)$/i.exec(text))) {
    let rest = m[1], measure: "centres" | "clear-gap" | null = null, side: Observer | null = null, twice = false;
    for (let tail; (tail = tails.find(([words]) => words.test(rest)));) {
      rest = rest.replace(tail[0], "");
      if (tail[1].measure) { twice ||= measure !== null; measure = tail[1].measure; }
      if (tail[1].observer) { twice ||= side !== null; side = tail[1].observer; }
    }
    // Names may hold these words too, so take the cut where both sides name something.
    const ways = [...rest.matchAll(/ (?:to (?:the )?|on the |the )?((?:stage |house )?(?:left|right) of|upstage of|downstage of|in front of|behind|above|below) /gi)]
      .map((w) => ({ before: rest.slice(0, w.index), words: w[1].toLowerCase(), after: rest.slice(w.index! + w[0].length) }))
      .filter((w) => cuts(w.before).length);
    const way = ways.find((w) => named(w.after).length && cuts(w.before).some(([p]) => named(p).length || points(p))) ?? ways[0];
    if (way) {
      const others = named(way.after), [direction, observer] = besideOf[way.words];
      return measured(way.before, (o, metres) => {
        if (!others.length) return { kind: "ask", about: "unknown-object" };
        // Nothing is measured from itself, so of two columns the other one is meant.
        const anchors = prefer(others.filter((a) => a !== o));
        if (!anchors.length) return { kind: "ask", about: "same-object" };
        if (anchors.length > 1) return { kind: "which", phrase: way.after.slice(0, 200), ids: anchors.slice(0, 20).map((a) => a.id) };
        // "Stage left as the audience sees it" says two different things.
        if (twice || (observer && side && observer !== side)) return { kind: "ask", about: "unknown-observer" };
        const placed = offsetPosition(o, anchors[0], metres, { direction, observer: observer ?? side, measure });
        if ("about" in placed) return { kind: "ask", about: QUESTIONS.find((q) => q === placed.about) ?? "unknown-observer" };
        if (!measure) return { kind: "ask", about: "unknown-measure" };
        return { kind: "edit", call: { tool: "move", input: { id: o.id, position: placed.to } } };
      });
    }
  }
  if ((m = /^(?:put|place|set|move) (.+?) and (.+) apart(, cent(?:re|er) to cent(?:re|er)| between cent(?:re|er)s)?$/i.exec(text))) {
    const centres = !!m[3], options = cuts(m[2]), option = [...options].reverse().find(([p]) => named(p).length) ?? options[0];
    if (!option) return { kind: "none" };
    let first = prefer(named(m[1])), second = prefer(named(option[0]));
    // "The column and the column": with one of the two picked, the other is the second.
    if (first.length === 1 && first[0] === second[0]) {
      const twins = named(m[1]);
      if (twins.length === 1) return { kind: "ask", about: "same-object" };
      if (twins.length === 2) second = twins.filter((o) => o !== first[0]);
      else first = second = twins;
    }
    if (!first.length || !second.length) return { kind: "ask", about: "unknown-object" };
    if (first.length > 1 || second.length > 1 || first[0] === second[0])
      return { kind: "which", phrase: text.slice(0, 200), ids: [...new Set([...first, ...second].map((o) => o.id))].slice(0, 20) };
    const pair = [first[0], second[0]], chosen = pair.filter((o) => preferred.includes(o.id)), mine = chosen.length || picked.length ? chosen : pair;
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
    // Turning a tilted object about its own axis is not a turn seen from above.
    if (tilted(object)) return { kind: "ask", about: "tilted-subject" };
    // Seen from above, a positive yaw is anticlockwise.
    const y = by ? object.rotation.y + (way === "clockwise" ? -value : value) : value;
    return { kind: "edit", call: { tool: "rotate", input: { id: object.id, rotation: { ...object.rotation, y: nano(y) } } } };
  }
  if ((m = /^finish (.+) in ([\p{L}-]+(?: [\p{L}-]+){0,2})$/iu.exec(text) ?? /^set the material of (.+) to ([\p{L}-]+(?: [\p{L}-]+){0,2})$/iu.exec(text))) {
    // A comparison, a choice or a second clause is not the name of a material.
    if (/\b(?:the|a|an|same|as|like|and|or|but|not|than|then|with|without|if|something|anything|any|its|it|time)\b/i.test(m[2])) return { kind: "none" };
    const found = target(m[1]);
    if (!("object" in found)) return found;
    if (!namesMaterial(m[2], objects)) return { kind: "ask", about: "unknown-material" };
    return { kind: "edit", call: { tool: "set material", input: { id: found.object.id, material: m[2].toLowerCase() } } };
  }
  return { kind: "none" };
}
