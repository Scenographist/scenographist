/**
 * Rooms read from a drawn plan (#1231), by fixed rules and without a model.
 * A room is a rectangle, or four lines that close at right angles. What comes
 * out are proposal rooms (breakdown-proposal.ts) for the designer to check:
 *
 * - A drawing has no size. The only scale is the length the designer gives for
 *   one side of one room; without it every size stays unresolved.
 * - The given side is `confirmed`. The other sides follow from the drawing, so
 *   they are only `suggested`.
 * - A plan shows no height, so height is always unresolved.
 * - Marks over a photo are never read: a photo has perspective.
 */
import { confirmDimension, MAX_PROPOSAL_ROOMS, PROPOSAL_VERSION, type Proposal, type ProposalDimension, type ProposalRoom } from "../breakdown-proposal";
import type { Breakdown, BreakdownRow } from "../breakdown";
import type { DrawAction, DrawingDocument } from "./document";

type Point = { x: number; y: number };
/** Sides in drawing pixels. Width is the side nearest to horizontal. */
export interface DrawnRoom { width: number; depth: number; centre: Point }
/** The length the designer gives for one side of one room, counted from 0. */
export interface DrawingScale { room: number; side: "width" | "depth"; metres: number }

/** How the id of a drawn room begins. */
const DRAWN = "room-drawn-";
/** A shorter side is a slip of the pen. */
const MIN_SIDE = 12;
/** How far apart two line ends may be and still meet. */
const JOIN = 12;
/** With more lines than this only rectangles are read: comparing them all would hold the page up. */
export const MAX_WALL_LINES = 500;
/** Centres and sides closer than this are the same room, drawn twice. */
const SAME = 4;
/** The most a corner may differ from a right angle: 5 degrees. */
const SKEW = Math.sin((5 * Math.PI) / 180);

const away = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const ends = (a: DrawAction): [Point, Point] => [a.points[0], a.endPoint ?? a.points[0]];

/** The room four lines close, from the first one on, always turning the same way. */
function closed(lines: DrawAction[], first: number, turn: 1 | -1, used: Set<number>): { room: DrawnRoom; lines: number[] } | null {
  const [start, end] = ends(lines[first]), walk = [first], corners: Point[] = [];
  let from = start, to = end;
  for (let side = 1; side <= 4; side++) {
    const length = away(from, to);
    let best: { line: number; near: Point; far: Point; gap: number } | null = null;
    // The fourth corner has to be the first line again.
    for (let line = side === 4 ? first : 0; line < (side === 4 ? first + 1 : lines.length); line++) {
      if (side < 4 && (used.has(line) || walk.includes(line))) continue;
      const [a, b] = ends(lines[line]);
      for (const [near, far] of side === 4 ? [[a, b]] : [[a, b], [b, a]]) {
        const gap = away(to, near), size = length * away(near, far);
        if (gap > JOIN || (best && gap >= best.gap)) continue;
        const u = { x: to.x - from.x, y: to.y - from.y }, v = { x: far.x - near.x, y: far.y - near.y };
        if (Math.abs(u.x * v.x + u.y * v.y) > SKEW * size || (u.x * v.y - u.y * v.x) * turn <= 0) continue;
        best = { line, near, far, gap };
      }
    }
    if (!best) return null;
    corners.push({ x: (to.x + best.near.x) / 2, y: (to.y + best.near.y) / 2 });
    if (side < 4) walk.push(best.line);
    from = best.near; to = best.far;
  }
  const [a, b, c, d] = corners, one = (away(a, b) + away(c, d)) / 2, other = (away(b, c) + away(d, a)) / 2;
  if (Math.min(one, other) < MIN_SIDE) return null;
  const flat = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
  return {
    lines: walk,
    room: { width: flat ? one : other, depth: flat ? other : one, centre: { x: (a.x + b.x + c.x + d.x) / 4, y: (a.y + b.y + c.y + d.y) / 4 } },
  };
}

/** The rooms of a plan in the order they were drawn, and how many other marks were left alone. Null over a photo. */
export function drawnRooms({ over, actions }: Pick<DrawingDocument, "over" | "actions">): { rooms: DrawnRoom[]; unread: number } | null {
  if (over !== null) return null;
  const marks = actions.filter((a) => !a.erase), lines = marks.filter((a) => a.type === "line" && away(...ends(a)) >= MIN_SIDE);
  const rooms: DrawnRoom[] = [], used = new Set<number>();
  let read = 0;
  const add = (room: DrawnRoom, strokes: number) => {
    read += strokes;
    if (!rooms.some((r) => away(r.centre, room.centre) <= SAME && Math.abs(r.width - room.width) <= SAME && Math.abs(r.depth - room.depth) <= SAME)) rooms.push(room);
  };
  for (const mark of marks) {
    if (mark.type === "rectangle") {
      const [a, b] = ends(mark), width = Math.abs(a.x - b.x), depth = Math.abs(a.y - b.y);
      if (Math.min(width, depth) >= MIN_SIDE) add({ width, depth, centre: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }, 1);
      continue;
    }
    const first = lines.indexOf(mark);
    if (first < 0 || lines.length > MAX_WALL_LINES || used.has(first)) continue;
    const found = closed(lines, first, 1, used) ?? closed(lines, first, -1, used);
    if (!found) continue;
    found.lines.forEach((line) => used.add(line));
    add(found.room, 4);
  }
  return { rooms, unread: marks.length - read };
}

const unresolved: ProposalDimension = { value: null, basis: "unresolved", source: null };
const size = (value: number, basis: "confirmed" | "suggested"): ProposalDimension => ({ value, basis, source: null });

/**
 * The proposal with the drawn rooms added after its own, and the ids they got,
 * which `withoutRooms` takes back. Throws, and changes nothing, when they do not
 * fit or the scale makes no sense.
 */
export function withDrawnRooms(proposal: Proposal | null, rooms: DrawnRoom[], scale: DrawingScale | null): { proposal: Proposal; added: string[] } {
  const base = proposal ?? { version: PROPOSAL_VERSION, rooms: [], objects: [], ambience: [], cues: [] };
  if (base.rooms.length + rooms.length > MAX_PROPOSAL_ROOMS) throw new Error(`A breakdown holds at most ${MAX_PROPOSAL_ROOMS} rooms`);
  let metresPerPixel: number | null = null;
  if (scale) {
    const drawn = rooms[scale.room]?.[scale.side];
    if (!drawn || !Number.isFinite(scale.metres) || scale.metres <= 0) throw new Error("Give the length of one side of a drawn room");
    metresPerPixel = scale.metres / drawn;
  }
  const side = (room: DrawnRoom, index: number, name: "width" | "depth"): ProposalDimension => {
    if (metresPerPixel === null || !scale) return unresolved;
    if (scale.room === index && scale.side === name) return size(scale.metres, "confirmed");
    // To the centimetre: a hand drawing says no more.
    const metres = Math.round(room[name] * metresPerPixel * 100) / 100;
    if (metres < 0.01 || metres > 10000) throw new Error("With this length another room would be too small or too large");
    return size(metres, "suggested");
  };
  const taken = new Set(base.rooms.map((r) => r.id)), added: string[] = [];
  const drawn = rooms.map((room, index): ProposalRoom => {
    let n = index + 1;
    while (taken.has(`${DRAWN}${n}`)) n++;
    const id = `${DRAWN}${n}`;
    taken.add(id);
    added.push(id);
    return { id, label: `Drawn room ${n}`, width: side(room, index, "width"), depth: side(room, index, "depth"), height: unresolved, source: null };
  });
  return { proposal: { ...base, rooms: [...base.rooms, ...drawn] }, added };
}

/** The proposal without these rooms. What was changed elsewhere since stays, and nothing points at a room that is gone. */
export function withoutRooms(proposal: Proposal, ids: readonly string[]): Proposal {
  const kept = <T extends { roomId: string | null }>(entry: T): T => (entry.roomId !== null && ids.includes(entry.roomId) ? { ...entry, roomId: null } : entry);
  return { ...proposal, rooms: proposal.rooms.filter((r) => !ids.includes(r.id)), objects: proposal.objects.map(kept), ambience: proposal.ambience.map(kept), cues: proposal.cues.map(kept) };
}

/** A room as a breakdown row, one plain box. Null while one of its sizes is unresolved: no height is filled in. */
export function roomRow({ label, width, depth, height }: ProposalRoom): Pick<BreakdownRow, "element" | "type" | "quantity" | "size" | "material" | "sourcePhrase" | "assumedSize"> | null {
  if (width.value === null || depth.value === null || height.value === null) return null;
  const sizes = { width, depth, height }, assumedSize: NonNullable<BreakdownRow["assumedSize"]> = {};
  // Nobody has given or accepted a suggested size, so the row says so too.
  for (const axis of ["width", "depth", "height"] as const) if (sizes[axis].basis === "suggested") assumedSize[axis] = sizes[axis].value!;
  return { element: label, type: "set", quantity: 1, size: { width: width.value, depth: depth.value, height: height.value }, material: "", sourcePhrase: null, assumedSize };
}

/** What the rooms change in a breakdown draft. Rows and proposal go together: the proposal points at rows by number. */
export type RoomDraft = Pick<Breakdown, "rows" | "proposal">;
/** The drawn rooms in a draft, each with the number of its row; null while it has none. */
export const drawnIn = ({ proposal }: RoomDraft) =>
  (proposal?.rooms ?? []).filter((room) => room.id.startsWith(DRAWN)).map((room) => ({ room, row: proposal!.objects.find((o) => o.roomId === room.id)?.row ?? null }));

/** The designer gives a drawn room its height, and with that it becomes a row. */
export function withRoomHeight({ rows, proposal }: RoomDraft, id: string, metres: number): RoomDraft {
  if (!proposal || proposal.objects.some((o) => o.roomId === id)) return { rows, proposal };
  const { proposal: next } = confirmDimension(proposal, id, "height", metres), row = roomRow(next.rooms.find((r) => r.id === id)!);
  if (!row) throw new Error("This room has no width or depth yet");
  return { rows: [...rows, { ...row, source: null, assumed: true }], proposal: { ...next, objects: [...next.objects, { row: rows.length, roomId: id }] } };
}

/** The draft without these rows. The proposal keeps pointing at the right ones, and a drawn room without its row waits for a height again. */
export function withoutRows({ rows, proposal }: RoomDraft, gone: readonly number[]): RoomDraft {
  const left = rows.filter((_, i) => !gone.includes(i));
  if (!proposal) return { rows: left, proposal };
  const open = proposal.objects.filter((o) => gone.includes(o.row)).map((o) => o.roomId);
  return {
    rows: left,
    proposal: {
      ...proposal,
      rooms: proposal.rooms.map((r) => (r.id.startsWith(DRAWN) && open.includes(r.id) ? { ...r, height: unresolved } : r)),
      // One stored earlier can point past the end, which would keep the scene from opening.
      objects: proposal.objects.filter((o) => o.row < rows.length && !gone.includes(o.row)).map((o) => ({ ...o, row: o.row - gone.filter((i) => i < o.row).length })),
    },
  };
}

/** The draft without its drawn rooms and their rows. Everything else stays as it is now. */
export function withoutDrawnRooms(draft: RoomDraft): RoomDraft {
  const drawn = drawnIn(draft), { rows, proposal } = withoutRows(draft, drawn.flatMap(({ row }) => row ?? []));
  return { rows, proposal: proposal && withoutRooms(proposal, drawn.map(({ room }) => room.id)) };
}
