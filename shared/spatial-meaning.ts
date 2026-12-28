/**
 * What a spatial instruction meant (#554): its original words, the parsed
 * length, whose left and right it used, how certain it was, and whether the
 * designer confirmed it. Pure and offline.
 *
 * Anything that could be read two ways returns `clarify` with every open
 * question. Nothing is guessed. A ready result is a `move` that has already
 * passed the same operation schema, locks and scene checks as a manual edit.
 *
 * World frame: metres, right handed, Y up. The audience sits at +Z looking
 * upstage (-Z), so the audience's right is +X. A performer facing them has
 * their own right at -X, so stage left is +X. An object's front is its local
 * +Z side (as in the clearance rules), and its own left is its local +X.
 */
import { z } from "zod";
import { applyOps, objectBox, SceneValidationError, validateScene, type Scene, type SceneObject, type SceneOp } from "./scene";
import { feetInches, METRES_PER_INCH, parseLength } from "./units";

export const MEANING_VERSION = "spatial-meaning/v1";
export const meaningLocales = ["en", "fr", "tr", "ar"] as const;
export type MeaningLocale = (typeof meaningLocales)[number];
const quantitySchema = z.object({ text: z.string().min(1).max(140), locale: z.enum(meaningLocales) }).strict();
export type Quantity = z.infer<typeof quantitySchema>;

// ---- lengths -----------------------------------------------------------------

export type LengthProblem = "missing-unit" | "ambiguous-number" | "unsupported-notation";
export type LengthReading = { ok: true; metres: number } | { ok: false; reason: LengthProblem };

/** Unit words that differ from the ones `parseLength` already reads. Order matters. */
const unitWords: Record<MeaningLocale, [RegExp, string][]> = {
  en: [],
  fr: [[/millim[èe]tres?/g, "mm"], [/centim[èe]tres?/g, "cm"], [/m[èe]tres?/g, "m"], [/pieds?/g, "ft"], [/pouces?/g, "in"]],
  tr: [[/milimetre/g, "mm"], [/santimetre|santim/g, "cm"], [/metre/g, "m"], [/ayak|fit/g, "ft"], [/inç/g, "in"]],
  // Feet come first: their word ends in the letter that alone means metres.
  ar: [[/أقدام|قدم/g, "ft"], [/بوصات|بوصة/g, "in"], [/ملليمتر|مليمتر|مم/g, "mm"], [/سنتيمتر|سم/g, "cm"], [/أمتار|متر|م/g, "m"]],
};
/** Invisible direction marks that come with copied right-to-left text. */
const marks = /[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g;

/** The text with its language's digits, decimal mark and unit words in the form `parseLength` reads, or null for a number with two readings. */
function plainLength({ text, locale }: Quantity): string | null {
  let t = text.normalize("NFC").replace(marks, "").replace(/[\u00a0\u202f\u2009]/g, " ").replace(/\u2212/g, "-").trim();
  if (locale === "ar") t = t.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/(\d)٫(\d)/g, "$1.$2");
  t = locale === "tr" ? t.toLocaleLowerCase("tr") : t.toLowerCase();
  if (locale === "fr" || locale === "tr") {
    // "1.200" is one thousand two hundred here, and 1.2 to an English reader.
    if (/\d\.\d{3}(?!\d)/.test(t) || /\d\.\d.*,|,.*\d\.\d/.test(t)) return null;
    t = t.replace(/(\d),(\d)/g, "$1.$2");
  } else if (/\d[,٬]\d/.test(t)) return null;
  for (const [word, unit] of unitWords[locale]) t = t.replace(word, unit);
  return t;
}
/** Reads an explicit length in its own language. Bare numbers and separators with two readings are refused. */
export function readLength(quantity: Quantity): LengthReading {
  const t = plainLength(quantity);
  if (t === null) return { ok: false, reason: "ambiguous-number" };
  if (/^[+-]?\s*(?:\d+(?:\.\d*)?|\.\d+)$/.test(t)) return { ok: false, reason: "missing-unit" };
  const metres = parseLength(t);
  if (metres === null) return { ok: false, reason: "unsupported-notation" };
  // To the nanometre, so 48 in, 4 ft and 1.2192 m store the same number.
  return { ok: true, metres: nano(metres) };
}
const nano = (v: number) => Math.round(v * 1e9) / 1e9 || 0;

/** A saved length written for a reader of `locale`. Reading it back gives the same value. */
export function writeLength(metres: number, locale: MeaningLocale): string {
  if (!Number.isFinite(metres)) return "—";
  const digits = nano(metres).toFixed(9).replace(/\.?0+$/, "");
  if (locale === "ar") return `${digits.replace(/\d/g, (d) => String.fromCharCode(0x660 + Number(d))).replace(".", "٫")} م`;
  return `${locale === "en" ? digits : digits.replace(".", ",")} m`;
}

/** Whether a length was given in feet or inches only. */
export function inFeet(quantity: Quantity): boolean {
  const t = plainLength(quantity);
  return t !== null && /f|in|['′’"″“”]/.test(t) && !/m/.test(t);
}
/** An eighth of an inch: the step a length in feet and inches is written in. */
export const EIGHTH_M = METRES_PER_INCH / 8;
/** A whole number of eighths of an inch in feet and inches. Reading it back gives the same value. */
export function writeFeet(metres: number, locale: MeaningLocale): string {
  // A fraction beside a whole number reads out of order from right to left, so Arabic gets decimal inches.
  return locale === "ar" ? writeLength(Math.round(metres / EIGHTH_M) / 8, "ar").replace("م", "بوصة") : feetInches(metres);
}

// ---- instructions ------------------------------------------------------------

const id = z.string().min(1).max(100);
export const directions = ["left", "right", "front", "behind", "upstage", "downstage", "above", "below"] as const;
export const observers = ["audience", "performer", "object"] as const;
export type Direction = (typeof directions)[number];
export type Observer = (typeof observers)[number];
const common = {
  /** The designer's words, kept exactly and never read again once parsed. */
  original: quantitySchema.extend({ text: z.string().min(1).max(500) }),
  subject: id,
  /** How sure the length is. An estimate must be confirmed before it can be applied. */
  basis: z.enum(["stated", "measured", "estimated"]),
  plusMinus: quantitySchema.nullable(),
};
export const instructionSchema = z.discriminatedUnion("kind", [
  z.object({ ...common, kind: z.literal("coordinate"), axis: z.enum(["x", "y", "z"]), value: quantitySchema }).strict(),
  z.object({
    ...common, kind: z.literal("offset"), distance: quantitySchema,
    direction: z.enum(directions),
    /** Whose left, right, front and back. Null when the words did not say. */
    observer: z.enum(observers).nullable(),
    /** The object to measure from, or null for where the subject is now. */
    anchor: id.nullable(),
    /** Between centres, or the clear space between the two. Null when the words did not say. */
    measure: z.enum(["centres", "clear-gap"]).nullable(),
  }).strict(),
]);
export type Instruction = z.infer<typeof instructionSchema>;

export type Question =
  | LengthProblem | "malformed" | "unknown-object" | "anchor-is-subject" | "unknown-observer" | "ambiguous-direction"
  | "negative-distance" | "negative-uncertainty" | "unknown-measure" | "tilted-object" | "gap-needs-straight-axis";
type Vec = { x: number; y: number; z: number };
/** The parsed meaning. Stored values are always metres and carry no language. */
export interface Meaning {
  version: typeof MEANING_VERSION;
  instruction: Instruction;
  metres: number;
  plusMinusMetres: number | null;
  /** The world direction of an offset, or null for a coordinate. */
  world: Vec | null;
  baseRevision: number;
  from: Vec;
  to: Vec;
  /** The position the designer agreed to, or null. */
  confirmed: Vec | null;
}
export type Resolution =
  | { state: "clarify"; questions: { about: Question; field: string }[] }
  | { state: "confirm"; meaning: Meaning }
  | { state: "blocked"; meaning: Meaning; reasons: string[] }
  | { state: "ready"; meaning: Meaning; ops: SceneOp[] };

const axisOf: Partial<Record<Direction, Vec>> = {
  upstage: { x: 0, y: 0, z: -1 }, downstage: { x: 0, y: 0, z: 1 }, above: { x: 0, y: 1, z: 0 }, below: { x: 0, y: -1, z: 0 },
};
/** The world direction, or the question to ask. */
function worldDirection(direction: Direction, observer: Observer | null, anchor: Pick<SceneObject, "rotation">): Vec | Question {
  const fixed = axisOf[direction];
  if (fixed) return fixed;
  if (observer === null) return "unknown-observer";
  const side = direction === "left" ? -1 : 1;
  if (observer !== "object") {
    // "In front of the plinth" is nearer the viewer to one person and beyond it to another.
    if (direction === "front" || direction === "behind") return "ambiguous-direction";
    return { x: observer === "audience" ? side : -side, y: 0, z: 0 };
  }
  if (anchor.rotation.x % 360 !== 0 || anchor.rotation.z % 360 !== 0) return "tilted-object";
  const local = direction === "front" ? [0, 1] : direction === "behind" ? [0, -1] : [-side, 0];
  const yaw = (anchor.rotation.y * Math.PI) / 180, c = Math.cos(yaw), s = Math.sin(yaw);
  const clean = (v: number) => Math.round(v * 1e12) / 1e12 || 0;
  return { x: clean(local[0] * c + local[1] * s), y: 0, z: clean(-local[0] * s + local[1] * c) };
}

type Placed = Pick<SceneObject, "position" | "size" | "rotation">;
/** Where `subject` ends up at `metres` from `anchor`, or from where it is now, or the question to ask. */
export function offsetPosition(subject: Placed, anchor: Placed | null, metres: number, words: {
  direction: Direction; observer: Observer | null; measure: "centres" | "clear-gap" | null;
}): { world: Vec; to: Vec } | { about: Question; field: string } {
  const from = anchor ?? subject, world = worldDirection(words.direction, words.observer, from);
  if (typeof world === "string") return { about: world, field: "observer" };
  let reach = metres;
  if (anchor && words.measure === "clear-gap") {
    const axis = (["x", "y", "z"] as const).find((k) => Math.abs(world[k]) === 1);
    if (!axis) return { about: "gap-needs-straight-axis", field: "measure" };
    for (const o of [anchor, subject]) { const b = objectBox(o); reach += (b.max[axis] - b.min[axis]) / 2; }
  }
  // Only the named direction is set. The other axes stay where the subject is.
  const to = { ...subject.position };
  for (const k of ["x", "y", "z"] as const) if (world[k]) to[k] = nano(from.position[k] + world[k] * reach);
  return { world, to };
}

/**
 * Works out what an instruction means in this scene. `confirmed` is the
 * position the designer agreed to; it only counts if the result is still that.
 */
export function resolveMeaning(scene: Scene, input: unknown, confirmed: Vec | null = null): Resolution {
  const parsed = instructionSchema.safeParse(input);
  if (!parsed.success) return { state: "clarify", questions: parsed.error.issues.map((i) => ({ about: "malformed", field: i.path.join(".") })) };
  const it = parsed.data, questions: { about: Question; field: string }[] = [];
  const ask = (about: Question, field: string) => { questions.push({ about, field }); };
  const length = (q: Quantity, field: string) => {
    const r = readLength(q);
    if (!r.ok) ask(r.reason, field);
    return r.ok ? r.metres : NaN;
  };
  const subject = scene.objects.find((o) => o.id === it.subject);
  if (!subject) ask("unknown-object", "subject");
  const metres = it.kind === "coordinate" ? length(it.value, "value") : length(it.distance, "distance");
  const plusMinusMetres = it.plusMinus && length(it.plusMinus, "plusMinus");
  if (plusMinusMetres !== null && plusMinusMetres < 0) ask("negative-uncertainty", "plusMinus");

  let world: Vec | null = null, to: Vec | null = subject ? { ...subject.position } : null;
  if (it.kind === "coordinate") {
    if (to) to[it.axis] = metres;
  } else {
    // "-1 m to the left" may be a slip or may mean right.
    if (metres < 0) ask("negative-distance", "distance");
    const anchor = it.anchor === null ? subject : scene.objects.find((o) => o.id === it.anchor);
    if (it.anchor !== null && !anchor) ask("unknown-object", "anchor");
    if (it.anchor !== null && it.anchor === it.subject) ask("anchor-is-subject", "anchor");
    if (it.anchor !== null && it.measure === null) ask("unknown-measure", "measure");
    if (subject && anchor) {
      const placed = offsetPosition(subject, it.anchor === null ? null : anchor, metres, it);
      if ("about" in placed) ask(placed.about, placed.field);
      else ({ world, to } = placed);
    }
  }
  if (questions.length || !subject || !to) return { state: "clarify", questions };

  const agreed = confirmed && (["x", "y", "z"] as const).every((k) => confirmed[k] === to[k]) ? { ...to } : null;
  const meaning: Meaning = {
    version: MEANING_VERSION, instruction: it, metres, plusMinusMetres, world,
    baseRevision: scene.revision, from: { ...subject.position }, to, confirmed: agreed,
  };
  const ops: SceneOp[] = [{ type: "move", id: subject.id, position: to }];
  try {
    const violations = validateScene(applyOps(scene, ops));
    if (violations.length) return { state: "blocked", meaning, reasons: violations.map((v) => v.message) };
  } catch (error) {
    if (error instanceof SceneValidationError) return { state: "blocked", meaning, reasons: error.violations.map((v) => v.message) };
    throw error;
  }
  return it.basis === "estimated" && !agreed ? { state: "confirm", meaning } : { state: "ready", meaning, ops };
}

// ---- showing a saved meaning in another language -------------------------------

const words: Record<MeaningLocale, { directions: Record<Direction, string>; observers: Record<Observer, string>; axis: string }> = {
  en: {
    directions: { left: "left", right: "right", front: "in front", behind: "behind", upstage: "upstage", downstage: "downstage", above: "up", below: "down" },
    observers: { audience: "as the audience sees it", performer: "as the performer sees it", object: "from the object's own side" }, axis: "axis",
  },
  fr: {
    directions: { left: "à gauche", right: "à droite", front: "devant", behind: "derrière", upstage: "vers le lointain", downstage: "vers la face", above: "vers le haut", below: "vers le bas" },
    observers: { audience: "vu du public", performer: "vu de l'interprète", object: "du côté propre de l'objet" }, axis: "axe",
  },
  tr: {
    directions: { left: "sola", right: "sağa", front: "öne", behind: "arkaya", upstage: "sahne gerisine", downstage: "sahne önüne", above: "yukarı", below: "aşağı" },
    observers: { audience: "seyirciye göre", performer: "oyuncuya göre", object: "nesnenin kendi yönüne göre" }, axis: "eksen",
  },
  ar: {
    directions: { left: "إلى اليسار", right: "إلى اليمين", front: "إلى الأمام", behind: "إلى الخلف", upstage: "نحو عمق المسرح", downstage: "نحو مقدمة المسرح", above: "إلى الأعلى", below: "إلى الأسفل" },
    observers: { audience: "من منظور الجمهور", performer: "من منظور المؤدي", object: "من جهة العنصر نفسه" }, axis: "المحور",
  },
};
const dirOf = (locale: MeaningLocale) => (locale === "ar" ? "rtl" as const : "ltr" as const);
/** Keeps a number and its sign together inside text that runs the other way. */
const isolate = (text: string) => `\u2068${text}\u2069`;

/**
 * Shows a saved meaning in `locale`. The value comes from the saved metres,
 * never from the original words, which are returned untouched with their own
 * language and direction. Observer words are always written out, because "left"
 * alone reads the same in a mirrored layout and may mean the other side.
 */
export function describeMeaning(meaning: Meaning, locale: MeaningLocale) {
  const w = words[locale], it = meaning.instruction, value = isolate(writeLength(meaning.metres, locale));
  const parts = it.kind === "coordinate"
    ? [`${w.axis} ${it.axis.toUpperCase()}`, value]
    : [value, w.directions[it.direction], ...(it.observer && !axisOf[it.direction] ? [w.observers[it.observer]] : [])];
  if (meaning.plusMinusMetres !== null) parts.push(`± ${isolate(writeLength(meaning.plusMinusMetres, locale))}`);
  return { locale, dir: dirOf(locale), text: parts.join(locale === "ar" ? "، " : ", "), original: { ...it.original, dir: dirOf(it.original.locale) } };
}
