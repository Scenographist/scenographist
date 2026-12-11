/**
 * Editable proposal (#6 M1): the rooms, object placements, ambience and cue
 * references a breakdown suggests, kept beside the legacy rows and never
 * replacing them. A breakdown without a proposal (every row stored before
 * this) reads as `null` and behaves exactly as before.
 *
 * Rules:
 * - Room ids are stable: derived from the room's label and its position in
 *   the brief, so the same brief always gives the same ids, and a designer's
 *   rename keeps the id.
 * - Objects point at legacy rows by index and at rooms by id; a room id that
 *   does not exist blocks preview (`proposalIssues`).
 * - Every dimension says where it came from: `supplied` (read from the brief,
 *   with its source range), `suggested` (the model's guess), `confirmed` (the
 *   designer set or accepted it) or `unresolved` (no value). An unresolved
 *   dimension stays null; nothing fills it in.
 * - Ambience is descriptive text only: no level, colour value or track.
 * - Cues are inert references to S09 playback score cue ids (T1, #380). No
 *   track, change or timing is created here; the score stays the only place
 *   playback is defined.
 * - Source ranges are UTF-16 offsets into the brief (as String.indexOf gives),
 *   and must not split a surrogate pair.
 */
import { z } from "zod";

export const PROPOSAL_VERSION = 1 as const;
export const MAX_PROPOSAL_ROOMS = 24;

const sourceSchema = z
  .object({ start: z.number().int().nonnegative(), end: z.number().int().positive() })
  .strict()
  .refine((s) => s.end > s.start, "A source range must not be empty");
export type SourceRange = z.infer<typeof sourceSchema>;

export const dimensionBases = ["supplied", "suggested", "confirmed", "unresolved"] as const;
export const dimensionSchema = z
  .object({
    /** Metres; null exactly when unresolved. */
    value: z.number().positive().max(10000).nullable(),
    basis: z.enum(dimensionBases),
    /** The brief text a supplied value was read from. */
    source: sourceSchema.nullable(),
  })
  .strict()
  .superRefine((d, ctx) => {
    if ((d.basis === "unresolved") !== (d.value === null))
      ctx.addIssue({ code: "custom", message: "A dimension has a value exactly when it is not unresolved" });
    if (d.basis === "supplied" && !d.source)
      ctx.addIssue({ code: "custom", message: "A supplied dimension needs the brief text it came from" });
  });
export type ProposalDimension = z.infer<typeof dimensionSchema>;

/** Same id shape as S09's playback score (shared/playback/score.ts in #397). */
export const stableIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/);

const axes = ["width", "depth", "height"] as const;
export type Axis = (typeof axes)[number];

export const proposalRoomSchema = z
  .object({
    id: stableIdSchema,
    label: z.string().trim().min(1).max(200),
    width: dimensionSchema,
    depth: dimensionSchema,
    height: dimensionSchema,
    source: sourceSchema.nullable(),
  })
  .strict();
export const proposalObjectSchema = z
  .object({
    /** Index into the breakdown's legacy rows. */
    row: z.number().int().nonnegative(),
    roomId: stableIdSchema.nullable(),
  })
  .strict();
export const ambienceSchema = z
  .object({
    roomId: stableIdSchema.nullable(),
    /** Words that describe the mood, for people. Never a level or setting. */
    descriptors: z.array(z.string().trim().min(1).max(60)).max(8),
    note: z.string().max(500),
  })
  .strict();
export const cueReferenceSchema = z
  .object({
    roomId: stableIdSchema.nullable(),
    label: z.string().trim().min(1).max(200),
    /** An S09 score cue id once one exists; null while the cue is only described. */
    cueId: stableIdSchema.nullable(),
  })
  .strict();
export const proposalSchema = z
  .object({
    version: z.literal(PROPOSAL_VERSION),
    rooms: z.array(proposalRoomSchema).max(MAX_PROPOSAL_ROOMS),
    objects: z.array(proposalObjectSchema),
    ambience: z.array(ambienceSchema).max(MAX_PROPOSAL_ROOMS + 1),
    cues: z.array(cueReferenceSchema).max(64),
  })
  .strict();
export type Proposal = z.infer<typeof proposalSchema>;
export type ProposalRoom = z.infer<typeof proposalRoomSchema>;

/** What a model may suggest. Sizes are optional; nothing here is trusted. */
export const modelProposalSchema = z
  .object({
    rooms: z
      .array(
        z
          .object({
            name: z.string().trim().min(1).max(200),
            sourcePhrase: z.string().max(10000).nullable(),
            size: z
              .object({ width: z.number().nullable(), depth: z.number().nullable(), height: z.number().nullable() })
              .strict()
              .partial()
              .optional(),
          })
          .strict(),
      )
      .max(MAX_PROPOSAL_ROOMS),
    /** Room name for each legacy row, by index; null leaves the row unplaced. */
    placements: z.array(z.string().max(200).nullable()).max(500).default([]),
    ambience: z
      .array(z.object({ room: z.string().max(200).nullable(), descriptors: z.array(z.string().max(60)).max(8), note: z.string().max(500).default("") }).strict())
      .max(MAX_PROPOSAL_ROOMS + 1)
      .default([]),
    cues: z.array(z.object({ room: z.string().max(200).nullable(), label: z.string().max(200) }).strict()).max(64).default([]),
  })
  .strict();
export type ModelProposal = z.infer<typeof modelProposalSchema>;

function slug(label: string) {
  const s = label
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return s || "room";
}

/** True when `i` falls between the two halves of a surrogate pair. */
function splitsPair(text: string, i: number) {
  if (i <= 0 || i >= text.length) return false;
  const before = text.charCodeAt(i - 1), after = text.charCodeAt(i);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

/** Problems with a source range against the brief, or null when it is valid. */
export function sourceProblem(brief: string, s: SourceRange | null): string | null {
  if (!s) return null;
  if (s.end > brief.length) return "runs past the end of the brief";
  if (splitsPair(brief, s.start) || splitsPair(brief, s.end)) return "splits a character";
  return null;
}

function locate(brief: string, phrase: string | null): SourceRange | null {
  if (!phrase?.trim()) return null;
  const start = brief.indexOf(phrase);
  return start >= 0 ? { start, end: start + phrase.length } : null;
}

/** Numbers followed by a metre unit inside the room's own source text. */
function suppliedMetres(text: string): number[] {
  return Array.from(text.matchAll(/(\d+(?:\.\d+)?)\s*(?:m|metres?|meters?)\b/gi), (m) => Number(m[1]));
}

/**
 * Build a proposal from a model's suggestion. A size counts as supplied only
 * when the same number in metres appears in the room's source phrase in the
 * brief; any other number is a suggestion; a missing one stays unresolved.
 */
export function proposalFromModel(raw: unknown, brief: string, rowCount: number): Proposal {
  const input = modelProposalSchema.parse(raw);
  const located = input.rooms.map((r, i) => ({ r, i, source: locate(brief, r.sourcePhrase) }));
  // Ids follow brief order (unlocated rooms last, in model order), so reordering the model's list does not move them.
  const ordered = [...located].sort(
    (a, b) => (a.source?.start ?? Infinity) - (b.source?.start ?? Infinity) || slug(a.r.name).localeCompare(slug(b.r.name)) || a.i - b.i,
  );
  const used = new Map<string, number>();
  const idByIndex = new Map<number, string>();
  for (const { r, i } of ordered) {
    const base = `room-${slug(r.name)}`, n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    idByIndex.set(i, n === 1 ? base : `${base}-${n}`);
  }
  const byName = new Map<string, string>();
  for (const { r, i } of located) if (!byName.has(r.name.trim().toLowerCase())) byName.set(r.name.trim().toLowerCase(), idByIndex.get(i)!);
  const ref = (name: string | null) => (name === null ? null : byName.get(name.trim().toLowerCase()) ?? null);

  const rooms = ordered.map(({ r, i, source }): ProposalRoom => {
    const stated = source ? suppliedMetres(brief.slice(source.start, source.end)) : [];
    const dim = (axis: Axis): ProposalDimension => {
      const v = r.size?.[axis];
      if (v == null || !Number.isFinite(v) || v <= 0 || v > 10000) return { value: null, basis: "unresolved", source: null };
      return stated.includes(v) ? { value: v, basis: "supplied", source } : { value: v, basis: "suggested", source: null };
    };
    return { id: idByIndex.get(i)!, label: r.name, width: dim("width"), depth: dim("depth"), height: dim("height"), source };
  });
  return proposalSchema.parse({
    version: PROPOSAL_VERSION,
    rooms,
    objects: input.placements.slice(0, rowCount).map((name, row) => ({ row, roomId: ref(name) })),
    ambience: input.ambience.map((a) => ({ roomId: ref(a.room), descriptors: a.descriptors.map((d) => d.trim()).filter(Boolean), note: a.note })),
    cues: input.cues.filter((c) => c.label.trim()).map((c) => ({ roomId: ref(c.room), label: c.label, cueId: null })),
  });
}

/** Everything that must be fixed before the proposal may be previewed. Empty means previewable. */
export function proposalIssues(p: Proposal, brief: string, rowCount: number): string[] {
  const issues: string[] = [];
  const parsed = proposalSchema.safeParse(p);
  if (!parsed.success) return parsed.error.issues.map((i) => `${i.path.join(".") || "proposal"}: ${i.message}`);
  const ids = new Set<string>();
  for (const room of p.rooms) {
    if (ids.has(room.id)) issues.push(`Duplicate room id ${room.id}`);
    ids.add(room.id);
    const problem = sourceProblem(brief, room.source);
    if (problem) issues.push(`Room ${room.id} source ${problem}`);
    for (const axis of axes) {
      const d = room[axis], dp = sourceProblem(brief, d.source);
      if (dp) issues.push(`Room ${room.id} ${axis} source ${dp}`);
      if (d.basis === "supplied" && d.source && !dp && !suppliedMetres(brief.slice(d.source.start, d.source.end)).includes(d.value!))
        issues.push(`Room ${room.id} ${axis} is marked supplied but the brief does not state ${d.value} m there`);
    }
  }
  const seenRows = new Set<number>();
  for (const o of p.objects) {
    if (o.row >= rowCount) issues.push(`Object row ${o.row} does not exist`);
    if (seenRows.has(o.row)) issues.push(`Object row ${o.row} is placed twice`);
    seenRows.add(o.row);
    if (o.roomId !== null && !ids.has(o.roomId)) issues.push(`Object row ${o.row} refers to missing room ${o.roomId}`);
  }
  p.ambience.forEach((a, i) => {
    if (a.roomId !== null && !ids.has(a.roomId)) issues.push(`Ambience ${i} refers to missing room ${a.roomId}`);
  });
  p.cues.forEach((c, i) => {
    if (c.roomId !== null && !ids.has(c.roomId)) issues.push(`Cue ${i} refers to missing room ${c.roomId}`);
  });
  return issues;
}

/**
 * The designer sets or accepts one dimension. An unresolved or suggested
 * value becomes confirmed; a value the designer already confirmed, or one the
 * brief supplied, is not confirmed again (the call returns `changed: false`).
 */
export function confirmDimension(p: Proposal, roomId: string, axis: Axis, value: number) {
  const room = p.rooms.find((r) => r.id === roomId);
  if (!room) throw new Error(`No room ${roomId}`);
  const current = room[axis];
  if (current.basis === "confirmed" || current.basis === "supplied") return { proposal: p, changed: false };
  const next = dimensionSchema.parse({ value, basis: "confirmed", source: null });
  return {
    proposal: { ...p, rooms: p.rooms.map((r) => (r.id === roomId ? { ...r, [axis]: next } : r)) },
    changed: true,
  };
}

/** Rename a room; its id and every reference to it stay. */
export function renameRoom(p: Proposal, roomId: string, label: string): Proposal {
  if (!p.rooms.some((r) => r.id === roomId)) throw new Error(`No room ${roomId}`);
  return { ...p, rooms: p.rooms.map((r) => (r.id === roomId ? proposalRoomSchema.parse({ ...r, label }) : r)) };
}
