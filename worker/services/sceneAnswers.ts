/**
 * Questions about a scene that need no model: its sizes, what changed, what a
 * seat sees, and what can be asked or made here. Read by fixed wordings and
 * answered from what is saved. Nothing is written, started or charged. An
 * answer never says more than the scene does, and one about seats always says
 * that it is an estimate.
 */
import type { Env } from "../env";
import { now } from "../lib/ids";
import { displayUnitsFor, formatLengthIn } from "../../shared/units";
import { diffScenes, workingSceneDiffers } from "../../shared/takes";
import { stageSettings, type SeatingBlockParams } from "../../shared/lens/stage/schema";
import { occluders, sampleActingArea, seatName, sightlines, standingLayout, seatingBlockSize, stageCentre, type SeatResult } from "../../shared/lens/stage/sightlines";
import type { Scene, SceneLog, SceneObject, SceneOp } from "../../shared/scene";
import type { AskInput } from "../../shared/session-api";
import { SessionError, type SeatAt } from "../../shared/sessions";
import { bare } from "./requestGrammar";
import { objectsNamed, outputReadiness, readFactQuestion } from "./requestRouter";
import { OUTPUTS, routeRequest, type Output } from "./requestRouting";
import { CHANGES, type RuleProposal } from "./ruleProposal";
import { proposeByRules, sceneLog } from "./sceneCommands";
import { WorkSessions } from "./sessions";

/** The other half of what can be asked in a session. */
export const QUESTIONS = "I can also say how many objects there are, how big one of them or the scene is, what changed since a take or since you were last here, and what the last row or the worst seat sees.";

export interface SceneAnswer {
  answer: string;
  /** Requests that can be sent next. */
  ask?: string[];
  /** The person has to say more. */
  question?: boolean;
  /** Set when it was read from the scene, which can change. */
  read?: { seat?: SeatAt };
}
type Question =
  | NonNullable<ReturnType<typeof readFactQuestion>>
  | { ask: "can-do" | "last-row" | "worst-seat" | "last-visit" }
  | { ask: "since-take"; name: string };

const VISIT = /^(?:(?:the |my )?last (?:visit|time)(?: i was here)?|i was (?:last )?here(?: last)?|i (?:last )?(?:left|looked))$/i;
const SEE_LEAST = "(?:see|sees|has|have) (?:the )?(?:least|worst(?: view)?)";
/** One whole sentence of a known form, or nothing. */
export function readQuestion(written: string): Question | null {
  if (written.length > 500) return null;
  const text = written.trim().replace(/\s+/g, " ").replace(/^(?:please |(?:can|could) you )?(?:tell me |say )/i, "").replace(/(?:,? please)?[?!.\s]*$/i, "").replace(/@(?=\S)/g, "");
  if (/^(?:what can (?:you|i|we) (?:do|ask|say|answer|change)(?: (?:for me|you))?(?: here)?|help)$/i.test(text)) return { ask: "can-do" };
  if (/^(?:what (?:does|do|can|will|would) (?:the )?(?:last|back) row see|what (?:do|can|will|would) (?:you|i|we|people) see (?:from|in) the (?:last|back) row)$/i.test(text)) return { ask: "last-row" };
  if (new RegExp(`^(?:(?:which|what) seats? ${SEE_LEAST}|(?:which|what|where) (?:is|are) the worst seats?|(?:which|what) is the seat that ${SEE_LEAST}|show (?:me )?the worst seat)$`, "i").test(text)) return { ask: "worst-seat" };
  const changed = /^(?:what(?:['\u2019]s| is| has)?|has anything|did anything) (?:changed?|different|new)(?: here| in (?:the|this|my) scene)?(?: since (.+))?$/i.exec(text);
  if (changed) return !changed[1] || VISIT.test(changed[1]) ? { ask: "last-visit" } : { ask: "since-take", name: changed[1] };
  return readFactQuestion(text);
}

/** Answers a request that is no change, or null when it is not read. After what the rules for changes made of it. */
export async function answerQuestion(env: Env, userId: string, sessionId: string, scene: Scene, input: AskInput, { reason, examples }: Pick<RuleProposal, "reason" | "examples">): Promise<SceneAnswer | null> {
  // First, because the name of an object or a take is whatever is written there.
  const both = changeAndQuestion(scene, input);
  if (both) return both;
  const question = readQuestion(input.text);
  if (question) switch (question.ask) {
    case "can-do": return { answer: `${CHANGES} ${QUESTIONS} ${MAKES_NOTHING}`, ask: [...examples, "what changed since I was last here?"] };
    case "can-make": return { answer: `${CHANGES} ${QUESTIONS} ${MAKES_NOTHING} ${(await whereMade(env, OUTPUTS)).join(" ")}` };
    case "count": return { answer: countOf(scene), read: {} };
    case "size": return sizeOf(scene, question.name, input);
    case "since-take": return sinceTake(env, userId, scene, question.name);
    case "last-visit": return sinceLastVisit(env, userId, sessionId, scene);
    default: return seatAnswer(scene, question.ask);
  }
  // "Make a video 10 m wide" has the form of a change to an object nobody has.
  return reason === "not-read" || reason === "unknown-object" ? cannotMake(env, scene, input.text) : null;
}

/** "Make the bench 2 m wide, and what does the last row see?" Neither half is taken for the whole. */
function changeAndQuestion(scene: Scene, { text: written, mentions, selection }: AskInput): SceneAnswer | null {
  // Each half is offered on a line of its own.
  const text = written.replace(/\s+/g, " ");
  if (text.length > 500) return null;
  const change = (part: string) => proposeByRules(scene, { instruction: part, mentions, selection }).reason !== "not-read";
  for (const cut of text.matchAll(/[.?!;,]\s*(?:(?:and|then|but) )*|\s+(?:(?:and|then|but) )+/gi)) {
    const parts = [text.slice(0, cut.index), text.slice(cut.index + cut[0].length)].map((part) => part.trim().replace(/[.,;!]+$/, ""));
    const asked = parts.findIndex((part) => readQuestion(part));
    if (asked >= 0 && change(parts[1 - asked])) return { answer: "That is a change and a question in one. Which one do you want first? Ask for one at a time.", ask: parts, question: true };
  }
  return null;
}

/* ------------------------------------------------------- what can be made */

const MAKES_NOTHING = "Asking here makes nothing new.";
/** Where the app itself makes it. Asking starts none of these. */
const PLACE: Partial<Record<Output, string>> = {
  layout: "A new layout starts in New scene.",
  lighting: "Lights are placed under Lights and cues, in Precision.",
  delivery: "Drawings and files come from Export.",
  model3d: "A 3D model for an object starts under Finish, in Precision.",
  environment: "A world starts from a World object, in its fields.",
};
const whereMade = async (env: Env, outputs: readonly Output[]) =>
  (await outputReadiness(env, outputs)).map(({ output, available, message }) => available ? PLACE[output] ?? "That does not start here." : message!);
const VERB = /^(?:(?:please|can you|could you|would you|will you|i want(?: you to)?|i need(?: you to)?|let['\u2019]?s|we need(?: to)?) )*(?:(?:render|generate|export) |(?:make|create|design|draw|build|produce|give me|give us) (?!(?:the|this|that|it|my|our)(?![\p{L}])))/iu;
/** Objects whose names hold a word for something that is made. */
const THING = /(?<!\p{L})(?:video|image|picture|photo|sound|music|audio|light|lighting|model) (?:walls?|screens?|frames?|desks?|systems?|booths?|stands?|bars?|boxe?s?|tables?)(?!\p{L})/iu;
/** Why what is asked for is not made here (#1480), or where it starts. Never a promise. */
async function cannotMake(env: Env, scene: Scene, text: string): Promise<SceneAnswer | null> {
  if (!VERB.test(text.trim()) || THING.test(text)) return null;
  const { outputs, questions } = await routeRequest({ text, scene });
  if (questions.some((q) => q.code === "say-only-what-to-make")) return null;
  const which = questions.find((q) => q.code === "which-output")?.choices ?? [];
  const meant = [...new Set([...outputs, ...(which.length < OUTPUTS.length ? which as Output[] : [])])];
  return meant.length ? { answer: `${MAKES_NOTHING} ${(await whereMade(env, meant)).join(" ")}` } : null;
}

/* ------------------------------------------------------------------ sizes */

function countOf({ objects }: Scene): string {
  const n = objects.length, hidden = objects.filter((o) => !o.visible).length;
  if (!n) return "This scene is empty: it has no objects yet.";
  return `There ${n === 1 ? "is 1 object" : `are ${n} objects`} in this scene${hidden ? `, ${hidden === n ? "hidden" : `${hidden} of them hidden`}` : ""}.`;
}
const lengths = (scene: Scene) => {
  const units = displayUnitsFor(scene);
  return (metres: number, digits = 2) => formatLengthIn(metres, units, digits);
};
function sizeOf(scene: Scene, name: string, { mentions, selection }: AskInput): SceneAnswer {
  const len = lengths(scene), dims = (s: SceneObject["size"]) => `${len(s.width)} wide, ${len(s.depth)} deep and ${len(s.height)} high`;
  const pointed = /^(?:it|this|that|(?:the )?selection|selected object)$/.test(name);
  const picked = scene.objects.filter((o) => mentions.includes(o.id)), named = pointed ? [] : objectsNamed(scene, name), meant = named.filter((o) => picked.includes(o));
  // What was picked is meant, also when it has another name by now.
  const found = meant.length ? meant : named.length || name === "scene" ? named : picked.length ? picked : pointed ? scene.objects.filter((o) => selection.includes(o.id)) : [];
  // An object can be called "The scene" too.
  const whole = name === "scene" && !meant.length ? `The scene${found.length ? " itself" : ""} is ${dims(scene.bounds)}.` : "";
  const say = (objects: string): SceneAnswer => ({ answer: [objects, whole].filter(Boolean).join(" "), read: {} });
  if (found.length === 1) return say(`${found[0].name} is ${dims(found[0].size)}.`);
  if (found.length) {
    const same = !pointed && found.every((o) => o.name === found[0].name);
    const shown = found.slice(0, 5).map((o) => `${same ? "" : `${o.name}, `}at x ${len(o.position.x, 1)}, z ${len(o.position.z, 1)}: ${dims(o.size)}`);
    return say(`${found.length} objects ${same ? `are called ${found[0].name}` : pointed && !picked.length ? "are selected" : "fit that"}: ${shown.join("; ")}${found.length > shown.length ? `; and ${found.length - shown.length} more` : ""}.`);
  }
  if (whole) return say("");
  if (pointed) return { answer: "Nothing is selected. Select an object, or name one.", question: true };
  return { answer: `No object in this scene is called “${name}” now. It may have been renamed or removed.`, read: {} };
}

/* ----------------------------------------------------------- what changed */

const MOST = 8;
/** "Bench 1 (moved 1.20 m), Wall (added) and 3 more". */
const listed = (changes: [name: string, what: string[]][]) =>
  changes.slice(0, MOST).map(([name, what]) => `${name} (${what.join(", ")})`).join(", ") + (changes.length > MOST ? ` and ${changes.length - MOST} more` : "");
const several = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const TOO = " The size or the settings of the scene changed too.";

interface TakeRow { id: string; number: number; name: string }
const takeName = ({ number, name }: TakeRow) => bare(name) === `take ${number}` ? name : `take ${number}, “${name}”`;
async function sinceTake(env: Env, userId: string, scene: Scene, asked: string): Promise<SceneAnswer> {
  const { results: takes } = await env.DB.prepare("SELECT id, number, name FROM takes WHERE scene_id = ? AND user_id = ? ORDER BY number").bind(scene.id, userId).all<TakeRow>();
  if (!takes.length) return { answer: "This scene has no takes yet, so there is nothing to compare it with. You can save one in Takes.", read: {} };
  const name = bare(asked), number = Number(/^take number (\d+)$/.exec(name)?.[1]), either = Number(/^take (\d+)$/.exec(name)?.[1]);
  // A take can have been given the name of another one's number.
  const meant = /^(?:last|latest|newest) take$/.test(name) ? takes.slice(-1) : takes.filter((t) => t.number === number || t.number === either || bare(t.name) === name);
  if (!meant.length) {
    const newest = takes.slice(-5);
    return { answer: `No take of this scene is called “${asked.replace(/^the /i, "")}”. ${takes.length > newest.length ? "The newest are" : takes.length === 1 ? "There is" : "There are"} ${newest.map(takeName).join("; ")}.`, ask: [`what changed since take number ${newest.at(-1)!.number}?`], question: true };
  }
  if (meant.length > 1) return { answer: `${meant.length} takes fit that: ${meant.slice(0, 5).map(takeName).join("; ")}. Which one?`, ask: meant.slice(0, 5).map((t) => `what changed since take number ${t.number}?`), question: true };
  const [take] = meant, row = await env.DB.prepare("SELECT snapshot FROM takes WHERE id = ? AND user_id = ?").bind(take.id, userId).first<{ snapshot: string }>();
  // Deleted between the two reads.
  if (!row) return { answer: "That take is gone, so there is nothing to compare with.", read: {} };
  const then = JSON.parse(row.snapshot) as Scene, changes = differences(then, scene);
  const settings = workingSceneDiffers({ ...then, objects: [] }, { ...scene, objects: [] });
  return { read: {}, answer: changes.length ? `Since ${takeName(take)}, ${changes.length === 1 ? "1 object is" : `${changes.length} objects are`} different: ${listed(changes)}.${settings ? TOO : ""}`
    : settings ? `Since ${takeName(take)}, no object changed. The size or the settings of the scene did.` : `Nothing changed since ${takeName(take)}.` };
}
/** Everything a restore of the take would put back, by object. */
function differences(then: Scene, scene: Scene): [string, string[]][] {
  const len = lengths(scene), before = new Map(then.objects.map((o) => [o.id, o])), found = new Map<string, [string, string[]]>();
  const add = (id: string, name: string, ...what: string[]) => { const known = found.get(id); if (known) known[1].push(...what); else found.set(id, [name, what]); };
  for (const d of diffScenes(then, scene)) {
    if (d.kind === "added" || d.kind === "removed") add(d.objectId, d.name, d.kind);
    if (d.kind === "moved") add(d.objectId, d.name, ...(d.distance! >= 0.05 ? [`moved ${len(d.distance!)}`] : []), ...(d.rotation ? ["turned"] : []));
    if (d.kind === "resized") add(d.objectId, d.name, ...(["width", "depth", "height"] as const).flatMap((k) => Math.abs(d.after![k] - d.before![k]) >= 0.05 ? [`${k} ${len(d.before![k])} to ${len(d.after![k])}`] : []));
    if (d.kind === "swapped") add(d.objectId, d.name, d.assetAfter ? "another 3D model" : "no 3D model any more");
  }
  for (const o of scene.objects) {
    const old = before.get(o.id);
    if (!old) continue;
    if (old.name !== o.name) add(o.id, o.name, `was called ${old.name}`);
    if (old.material !== o.material) add(o.id, o.name, "another material");
    if (old.visible !== o.visible) add(o.id, o.name, o.visible ? "shown" : "hidden");
    // The rest is not spelled out, but never left unsaid.
    const same = { ...o, position: old.position, size: old.size, rotation: old.rotation, asset: old.asset, name: old.name, material: old.material, visible: old.visible };
    const only = (object: SceneObject) => ({ bounds: scene.bounds, settings: {}, objects: [object] });
    if (workingSceneDiffers(only(old), only(found.has(o.id) ? same : o))) add(o.id, o.name, found.has(o.id) ? "other details" : "small details");
  }
  return Array.from(found.values());
}

/** Questions and other use of sessions closer together than this are one visit. */
const VISIT_GAP_MS = 30 * 60_000;
/** When the visit before this one ended, as far as the person's sessions on this scene say; null when they do not. */
async function lastVisit(env: Env, userId: string, sessionId: string, sceneId: string): Promise<number | null> {
  const store = new WorkSessions(env), page = { sceneId, limit: 20 };
  const others = (await Promise.all((["active", "archived"] as const).map((state) => store.list(userId, null, state, page)))).flat().filter((s) => s.id !== sessionId);
  // A list knows only when each was last used, which can be in this visit: the newest are read for what came before.
  const read = [sessionId, ...others.sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt)).slice(0, 5).map((s) => s.id)];
  const said = await Promise.all(read.map((id) => store.messages(userId, id, { limit: 100 }).catch((e) => { if (e instanceof SessionError) return []; throw e; })));
  const times = [...said.flat().map((m) => m.createdAt), ...others.map((s) => s.lastActiveAt)];
  let from = Date.parse(now());
  for (const time of times.map((t) => Date.parse(t)).sort((a, b) => b - a)) {
    if (from - time >= VISIT_GAP_MS) return time;
    from = Math.min(from, time);
  }
  return null;
}
function ago(ms: number): string {
  const hours = ms / 3_600_000;
  return hours < 1.5 ? `${several(Math.round(ms / 60_000), "minute")} ago` : hours < 48 ? `${several(Math.round(hours), "hour")} ago` : `${several(Math.round(hours / 24), "day")} ago`;
}
const DONE: Partial<Record<SceneOp["type"], string>> = { add: "added", remove: "removed", move: "moved", resize: "resized", rotate: "turned", rename: "renamed", "set material": "another material", "set asset": "another 3D model" };
const doneBy = (op: SceneOp) => op.type === "set visible" ? (op.visible ? "shown" : "hidden") : op.type === "set locked" ? (op.locked ? "locked" : "unlocked") : DONE[op.type] ?? "other details";
async function sinceLastVisit(env: Env, userId: string, sessionId: string, scene: Scene): Promise<SceneAnswer> {
  const last = await lastVisit(env, userId, sessionId, scene.id);
  if (last === null) return { answer: "Your sessions on this scene show no visit before this one, so there is nothing to compare with. You can compare with a take instead.", ask: ["what changed since the last take?"], read: {} };
  const log = (await sceneLog(env, userId, scene.id, 0)).filter((entry) => entry.revision <= scene.revision);
  const onlyTakes = ({ ops }: SceneLog) => ops.length > 0 && ops.every((op) => op.type === "set scene setting" && op.key === "takes");
  const since = log.filter((entry) => Date.parse(entry.time) > last), edits = since.filter((entry) => !onlyTakes(entry));
  // The scene keeps its newest edits only. The one before the visit has to be there, or the first of all.
  const complete = since.length < log.length || (log[0]?.revision ?? scene.revision + 1) <= 1 || !scene.revision;
  const names = new Map<string, string>(), changes = new Map<string, Set<string>>();
  let settings = false, whole = false;
  for (const { ops } of log) for (const op of ops) if (op.type === "add") names.set(op.object.id, op.object.name); else if (op.type === "rename") names.set(op.id, op.name);
  for (const o of scene.objects) names.set(o.id, o.name);
  for (const { ops, snapshotRequired } of edits) {
    // A restored take puts these back whether they differ or not, and the list of edits does not say which.
    whole ||= !!snapshotRequired;
    for (const op of ops) {
      if (op.type === "set scene setting") settings ||= op.key !== "takes";
      else {
        const id = op.type === "add" ? op.object.id : op.id;
        changes.set(id, (changes.get(id) ?? new Set()).add(doneBy(op)));
      }
    }
  }
  const visit = `You last used a session on this scene ${ago(Date.parse(now()) - last)}.`, older = complete ? "" : " Older edits are not kept, so there may be more.";
  if (!edits.length) return { answer: `${visit} ${complete ? "Nothing in the scene changed since then." : "No edit since then is kept."}${older}`, read: {} };
  const list = listed(Array.from(changes, ([id, what]) => [names.get(id) ?? "an object that is gone", Array.from(what)]));
  return { answer: `${visit} Since then ${several(edits.length, "edit")} ${edits.length === 1 ? "was" : "were"} saved${list ? `: ${list}` : ""}.${settings ? TOO : whole ? ` The size or the settings of the scene may have changed${list ? " too" : ""}.` : ""}${older}`, read: {} };
}

/* ------------------------------------------------------------------ seats */

/** Lines of sight times what each is tested against. Under a second of work; the panel, in the browser, has no limit. */
export const SEAT_WORK = 1_500_000;
const PANEL = "Precision, Lights and cues, Sightlines";
/** Squares of floor that a line crosses in an ordinary theatre. The limit has room for those. */
const NEAR = 50;
/** Counted without making the seats or the points, which could be millions. */
function seatWork(scene: Scene) {
  const side = (v: number[]) => ({ at: (Math.max(...v) + Math.min(...v)) / 2, size: Math.max(...v) - Math.min(...v) }), area = stageSettings(scene).actingArea;
  const x = side(area.map((p) => p.x)), z = side(area.map((p) => p.z)), points = Math.max(1, Math.round(x.size)) * Math.max(1, Math.round(z.size));
  let seats = 0, extra = 0;
  for (const o of scene.objects) {
    const p = o.params as SeatingBlockParams, block = o.kind === "seating_block", count = block ? p.rows * p.seatsPerRow : standingLayout(o)?.count ?? 0;
    if (!count) continue;
    const { width, depth } = block ? seatingBlockSize(p) : o.size, spread = Math.hypot(width, depth, x.size, z.size) / Math.sqrt(12);
    seats += count;
    // Other people are looked for in every 1 m square a line crosses, so a block far away costs more, and so does one with more in a square than fit there.
    const squares = Math.hypot(o.position.x - x.at, spread) + Math.hypot(o.position.z - z.at, spread), crowd = block ? Math.max(0, Math.min(count, 1 / (p.rowSpacing * p.seatSpacing)) - 6) : 0;
    // Four squares, or sixteen people, take as long as one test.
    extra += (count * points * Math.max(0, squares + crowd / 4 - NEAR)) / 4;
  }
  const inTheWay = occluders(scene.objects).length;
  return { seats, tests: seats * (points + 12 + inTheWay) * (inTheWay + 4), extra };
}
function seatAnswer(scene: Scene, ask: "last-row" | "worst-seat"): SceneAnswer {
  const stage = scene.discipline === "stage", { seats: count, tests, extra } = seatWork(scene), settings = stageSettings(scene);
  if (!count) return { answer: `This scene has no seats, so there is no view to work out. ${stage ? `Add a seating block in ${PANEL}.` : "Add a standing area from Equipment, in the full workspace."}`, read: {} };
  if (tests + extra > SEAT_WORK) return { answer: `${tests > SEAT_WORK ? `${count.toLocaleString("en")} places with this much around them are too many to work out in an answer.` : "These seats are too far from the acting area, or too close together, to work out what they see in an answer."} ${stage ? `The panel can, in your browser: ${PANEL}.` : "The Sightlines panel works in your browser and can, but only stage scenes have it."}`, read: {} };
  if (!sampleActingArea(settings.actingArea).length) return { answer: `The acting area is too small to look at.${stage ? ` Draw it again in ${PANEL}.` : ""}`, read: {} };
  // People are in the way of each other here, as with "People block the view" in the panel.
  const { seats } = sightlines(scene.objects, settings, { audience: true });
  const centre = stageCentre(settings), len = lengths(scene), blocks = new Map(seats.map(({ seat }) => [seat.blockId, seat.section]));
  /** Which block, where there are more: its section, or its name and then its place where those are shared. */
  const inBlock = ({ seat }: SeatResult) => {
    if (blocks.size < 2) return "";
    if (Array.from(blocks.values()).filter((section) => section === seat.section).length < 2) return ` of ${seat.section}`;
    const all = scene.objects.filter((o) => blocks.has(o.id)), o = all.find((b) => b.id === seat.blockId)!;
    return ` of ${o.name}${all.some((b) => b !== o && b.name === o.name) ? ` at x ${len(o.position.x, 1)}, z ${len(o.position.z, 1)}` : ""}`;
  };
  const name = (r: SeatResult) => `${seatName(r.seat)}${inBlock(r)}`;
  const part = (v: number) => v >= 1 - 1e-9 ? "all" : v <= 0 ? "none" : v < 0.01 ? "less than 1%" : `${Math.min(99, Math.round(v * 100))}%`;
  const least = (of: SeatResult[]) => of.reduce((a, b) => (b.visible < a.visible - 1e-9 ? b : a)), most = (of: SeatResult[]) => Math.max(...of.map((r) => r.visible));
  const way = (of: SeatResult[]) => {
    const ids = new Set(of.flatMap((r) => r.blockers)), names = scene.objects.filter((o) => ids.has(o.id)).map((o) => o.name);
    const all = [...names.slice(0, 3), ...(names.length > 3 ? [`${names.length - 3} more objects`] : []), ...(of.some((r) => r.people) ? ["other people"] : [])];
    return all.length ? ` In the way: ${all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all.at(-1)}` : all[0]}.` : "";
  };
  const worst = least(seats), equal = most(seats) - worst.visible <= 1e-9, AREA = "of the acting area", standing = seats.some((r) => r.seat.standing);
  const say: string[] = [];
  if (ask === "last-row") {
    // Farthest from the stage, whichever way a block is turned. People who stand have no rows of their own.
    const seated = seats.filter((r) => !r.seat.standing), rows = new Map<string, SeatResult[]>();
    for (const r of seated.length ? seated : seats) {
      const key = `${r.seat.row} ${r.seat.blockId}`, row = rows.get(key);
      if (row) row.push(r); else rows.set(key, [r]);
    }
    const far = (row: SeatResult[]) => row.reduce((s, r) => s + Math.hypot(r.seat.eye.x - centre.x, r.seat.eye.z - centre.z), 0) / row.length;
    const last = Array.from(rows.values()).reduce((a, b) => (far(b) > far(a) + 1e-9 ? b : a)), low = least(last), high = most(last);
    const row = `row ${last[0].seat.row}${inBlock(last[0])}`;
    say.push(high - low.visible <= 1e-9 ? `From every ${low.seat.standing ? "place" : "seat"} in ${row}, the last row, you see ${part(high)} ${AREA}.${way(last)}`
      : `From ${row}, the last row, you see from ${part(low.visible)} to ${part(high)} ${AREA}. ${low.seat.standing ? "Person" : "Seat"} ${low.seat.number} sees least.${way(last)}`);
    if (worst.visible < low.visible - 1e-9) say.push(`Of all, ${name(worst)} sees least: ${part(worst.visible)}.`);
  } else if (seats.length === 1) say.push(`There is one place, ${name(worst)}. It sees ${part(worst.visible)} ${AREA}.${way([worst])}`);
  else if (equal) say.push(`No seat is worse than another: every one sees ${part(worst.visible)} ${AREA}.${way(seats)}`);
  else {
    const same = seats.filter((r) => r.visible - worst.visible <= 1e-9).length - 1;
    say.push(`${name(worst).replace(/^r/, "R")} sees least: ${part(worst.visible)} ${AREA}.${same ? ` ${same} other${same === 1 ? "" : "s"} see${same === 1 ? "s" : ""} as little.` : ""}${way([worst])}`);
  }
  say.push(`An estimate from the boxes and sizes in this scene, for what is ${len(settings.targetHeight, 1)} above the floor, with everyone ${standing ? "seated or standing" : "seated"} upright. It was not checked in the theatre and is not a certification.`);
  const { blockId: objectId, row, number } = worst.seat;
  return { answer: say.join(" "), read: equal && (worst.visible >= 1 - 1e-9 || seats.length > 1) ? {} : { seat: { objectId, row, number } } };
}
