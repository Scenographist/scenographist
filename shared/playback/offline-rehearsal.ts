import { z } from "zod";
import { MAX_TICK48, Playback48, frameToTick48, score48Schema } from "./score48";
import { canonicalJson, sha256Hex } from "../export/take-publication";

export const OFFLINE_REHEARSAL = "scenographist.offline-rehearsal/1";
const identity = z.string().min(1).max(200);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const tick = z.number().int().min(0).max(MAX_TICK48);
const format = z.literal(OFFLINE_REHEARSAL);

export const rehearsalPlanSchema = z.object({
  format, takeId: identity, takeDigest: digest, score: score48Schema,
  authorities: z.array(identity).min(1).max(16),
  branches: z.array(z.object({ id: identity, cueIds: z.array(identity).min(1).max(2000) }).strict()).max(8),
  captions: z.record(identity, z.string().trim().min(1).max(4000)),
}).strict().superRefine((plan, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: "custom", message });
  const unique = (items: string[]) => new Set(items).size === items.length;
  if (!unique(plan.authorities) || !unique(plan.branches.map(b => b.id))) issue("Repeated authority or branch");
  const choices = plan.branches.flatMap(b => b.cueIds);
  if (!unique(choices)) issue("A branch-specific cue must belong to exactly one branch");
  const ids = new Set(plan.score.cues.map(c => c.id));
  if ([...choices, ...Object.keys(plan.captions)].some(id => !ids.has(id))) issue("Unknown caption or branch cue");
});
export type RehearsalPlan = z.infer<typeof rehearsalPlanSchema>;

const command = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("source"), source: identity, online: z.boolean() }).strict(),
  z.object({ kind: z.literal("select-source"), source: identity }).strict(),
  z.object({ kind: z.literal("branch"), branch: identity }).strict(),
  z.object({ kind: z.literal("resume") }).strict(),
  z.object({ kind: z.literal("interrupt") }).strict(),
  z.object({ kind: z.literal("seek"), to: tick }).strict(),
  z.object({ kind: z.literal("go"), source: identity }).strict(),
  z.object({ kind: z.literal("presence"), source: identity, zoneIds: z.array(identity).max(1000) }).strict(),
  z.object({ kind: z.literal("ack"), source: identity, occurrence: identity, outcome: z.enum(["observed", "unknown"]) }).strict(),
  z.object({ kind: z.literal("display"), frame: z.number().int().nonnegative().max(1_000_000_000), sample: tick }).strict(),
]);
const journalSchema = z.object({
  format, planDigest: digest,
  entries: z.array(z.object({ id: identity, seq: z.number().int().positive(), wallTick: tick, command }).strict()).max(10000),
}).strict();
export type RehearsalJournal = z.infer<typeof journalSchema>;
export type RehearsalCommand = z.infer<typeof command>;

export async function emptyRehearsalJournal(input: unknown): Promise<RehearsalJournal> {
  const plan = rehearsalPlanSchema.parse(input);
  return { format: OFFLINE_REHEARSAL, planDigest: await sha256Hex(canonicalJson(plan)), entries: [] };
}

interface Occurrence {
  id: string;
  cue: string;
  projectTick: number;
  wallTick: number;
  pass: number;
  authority: string;
  caption: string | null;
  status: "planned" | "observed" | "late" | "unknown";
  acknowledgedWallTick: number | null;
}

/** Pure journal readback through an explicit boundary. No live output or hardware is accepted. */
export async function replayOfflineRehearsal(rawPlan: unknown, rawJournal: unknown, throughWallTick: number) {
  const plan = rehearsalPlanSchema.parse(rawPlan);
  const journal = journalSchema.parse(rawJournal);
  const end = tick.parse(throughWallTick);
  if (await sha256Hex(canonicalJson(plan)) !== journal.planDigest) throw new Error("The journal belongs to a different frozen rehearsal");
  const sources = new Set<string>();
  let authority: string | null = null, branch: string | null = null, wall = 0, readEvents = 0;
  const branchFor = new Map(plan.branches.flatMap(choice => choice.cueIds.map(id => [id, choice.id] as const)));
  const playback = new Playback48(plan.score, [], cue => !branchFor.has(cue.id) || branchFor.get(cue.id) === branch);
  const loopSpan = plan.score.loop ? plan.score.loop.end - plan.score.loop.start : 0;
  const notes: { input: string; wallTick: number; status: "held" | "skipped" | "authority" | "paused"; reason: string }[] = [];
  const observations: { frame: number; expectedSample: number; observedSample: number; offsetSamples: number; wallTick: number }[] = [];
  const ledger: Occurrence[] = [];
  const seen = new Map<string, string>();
  let sequence = 0;
  const note = (input: string, status: typeof notes[number]["status"], reason: string) => notes.push({ input, wallTick: wall, status, reason });

  function collect(input: string, occurrenceWall: (projectTick: number, pass: number) => number) {
    const events = playback.eventsSince(readEvents);
    readEvents += events.length;
    for (const event of events) {
      if (event.type === "hold") {
        notes.push({ input, wallTick: occurrenceWall(event.tick, event.pass), status: "held", reason: event.cueId });
      }
      if (event.type !== "cue" || !authority) continue;
      ledger.push({
        id: `cue-${ledger.length + 1}`, cue: event.cueId, projectTick: event.tick, wallTick: occurrenceWall(event.tick, event.pass),
        pass: event.pass, authority, caption: plan.captions[event.cueId] ?? null, status: "planned", acknowledgedWallTick: null,
      });
    }
  }

  const advance = (to: number) => {
    const previousWall = wall, current = playback.tick, pass = playback.pass;
    playback.advance(to - wall);
    collect("clock", (at, occurrencePass) => previousWall + at - current + (occurrencePass - pass) * loopSpan);
    wall = to;
  };

  for (const entry of journal.entries) {
    const encoded = canonicalJson(entry);
    if (seen.has(entry.id)) {
      if (seen.get(entry.id) !== encoded) throw new Error("Conflicting duplicate rehearsal input");
      continue;
    }
    if (entry.seq <= sequence || entry.wallTick < wall || entry.wallTick > end) throw new Error("Rehearsal inputs are out of sequence or outside the requested clock");
    seen.set(entry.id, encoded);
    sequence = entry.seq;
    advance(entry.wallTick);
    const action = entry.command;
    if ("source" in action && !plan.authorities.includes(action.source)) throw new Error("Unknown rehearsal authority");
    switch (action.kind) {
      case "source":
        if (action.online) sources.add(action.source);
        else {
          sources.delete(action.source);
          if (authority === action.source) {
            playback.apply({ kind: "pause" });
            authority = null;
            note(entry.id, "held", "Selected source lost. Choose an available authority before resuming.");
          }
        }
        break;
      case "select-source":
        if (playback.playing || !sources.has(action.source)) note(entry.id, "held", "Select an available authority while paused.");
        else { authority = action.source; note(entry.id, "authority", action.source); }
        break;
      case "branch":
        if (!plan.branches.some(b => b.id === action.branch)) throw new Error("Unknown branch");
        if (playback.playing || playback.held) note(entry.id, "held", "Pause and resolve or scrub the held cue before changing branches.");
        else branch = action.branch;
        break;
      case "resume":
        if (!authority || (plan.branches.length && !branch)) note(entry.id, "held", "Select an authority and a branch before resuming.");
        else playback.apply({ kind: "play" });
        break;
      case "interrupt":
        playback.apply({ kind: "pause" });
        note(entry.id, "paused", "Interrupted. An explicit Resume is required.");
        break;
      case "seek":
        playback.apply({ kind: "pause" });
        playback.apply({ kind: "seek", to: action.to });
        break;
      case "go":
      case "presence":
        if (!playback.playing || action.source !== authority) note(entry.id, "held", "The selected authority must resume before triggering a cue.");
        else playback.apply(action.kind === "go" ? { kind: "go" } : { kind: "presence", zoneIds: action.zoneIds });
        break;
      case "ack": {
        const row = ledger.find(item => item.id === action.occurrence);
        if (!row || row.authority !== action.source || row.status !== "planned") note(entry.id, "skipped", "Unmatched, competing or already resolved acknowledgement.");
        else {
          row.status = action.outcome === "unknown" ? "unknown" : wall - row.wallTick > 4800 ? "late" : "observed";
          row.acknowledgedWallTick = wall;
        }
        break;
      }
      case "display": {
        const expectedSample = frameToTick48(action.frame, plan.score.frameRate);
        observations.push({ frame: action.frame, expectedSample, observedSample: action.sample, offsetSamples: action.sample - expectedSample, wallTick: wall });
        break;
      }
    }
    collect(entry.id, () => wall);
  }
  advance(end);
  return {
    source: "offline-simulation" as const, format: OFFLINE_REHEARSAL, takeId: plan.takeId, takeDigest: plan.takeDigest, planDigest: journal.planDigest,
    authority, available: Array.from(sources).sort(), branch, projectTick: playback.tick, pass: playback.pass,
    paused: !playback.playing, held: playback.held, ledger, notes, observations,
    state: playback.sample(), pendingCaptions: ledger.filter(row => row.status === "planned" && row.caption).map(row => row.caption!),
  };
}
