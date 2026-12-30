/** #1231: a drawn room becomes a footprint, its size only from what the designer gives, its height open. Synthetic drawings. */
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import app from "../index";
import { drawingDocument, type DrawAction } from "../../shared/drawing/document";
import { drawnIn, drawnRooms, MAX_WALL_LINES, roomRow, withDrawnRooms, withoutDrawnRooms, withoutRooms, withoutRows, withRoomHeight, type RoomDraft } from "../../shared/drawing/rooms";
import { confirmDimension, MAX_PROPOSAL_ROOMS, proposalIssues, proposalSchema, type Proposal } from "../../shared/breakdown-proposal";
import type { Breakdown } from "../../shared/breakdown";
import { json, registerUser, resetDatabase } from "./helpers";

type XY = [number, number];
const mark = (type: DrawAction["type"], [x, y]: XY, [ex, ey]: XY, more: Partial<DrawAction> = {}): DrawAction => ({ type, points: [{ x, y }], endPoint: { x: ex, y: ey }, color: "#000000", strokeWidth: 3, erase: false, ...more });
const box = (a: XY, b: XY) => mark("rectangle", a, b);
const line = (a: XY, b: XY) => mark("line", a, b);
const eraser = (a: XY, b: XY) => mark("path", a, a, { points: [a, b].map(([x, y]) => ({ x, y })), strokeWidth: 20, erase: true });
/** Read as they are saved: rounded, without what was erased. */
const read = (...actions: DrawAction[]) => drawnRooms(drawingDocument(actions, null))!;
const sides = (...actions: DrawAction[]) => read(...actions).rooms.map((r) => [Math.round(r.width), Math.round(r.depth)]);

describe("which marks are rooms", () => {
  it("reads rectangles in the order they were drawn, whichever corner they start from", () => {
    expect(read(box([100, 100], [300, 200]), box([700, 500], [400, 300]))).toEqual({
      rooms: [{ width: 200, depth: 100, centre: { x: 200, y: 150 } }, { width: 300, depth: 200, centre: { x: 550, y: 400 } }], unread: 0,
    });
  });
  it("reads four lines that close, drawn in any order and direction, a little open or askew", () => {
    const [top, right, bottom, left] = [line([100, 100], [300, 104]), line([305, 100], [302, 250]), line([98, 252], [300, 250]), line([100, 245], [103, 98])];
    for (const order of [[top, right, bottom, left], [bottom, top, left, right], [left, bottom, right, top]]) {
      const { rooms: [room, ...rest], unread } = read(...order);
      expect(rest).toEqual([]);
      expect(unread).toBe(0);
      expect(Math.abs(room.width - 201)).toBeLessThan(4);
      expect(Math.abs(room.depth - 150)).toBeLessThan(4);
    }
  });
  it("reads four lines drawn one after another, clockwise or not", () => {
    const corners: XY[] = [[100, 100], [300, 100], [300, 200], [100, 200]];
    for (const round of [corners, [...corners].reverse()]) expect(sides(...round.map((from, i) => line(from, round[(i + 1) % 4])))).toEqual([[200, 100]]);
  });
  it("is not led away by walls that go on outside the room", () => {
    // Each outside wall starts nearer to the corner than the room's own next wall.
    const room = [line([103, 100], [300, 100]), line([300, 103], [300, 200]), line([297, 200], [100, 200]), line([100, 197], [100, 100])];
    const outside = [line([300, 100], [300, 30]), line([300, 200], [380, 200]), line([100, 200], [100, 280]), line([100, 100], [30, 100])];
    const { rooms, unread } = read(...outside, ...room);
    expect(rooms.map((r) => [Math.round(r.width / 10), Math.round(r.depth / 10)])).toEqual([[20, 10]]);
    expect(unread).toBe(4);
  });
  it("reads a room that is turned on the page", () => {
    expect(sides(line([200, 100], [360, 220]), line([360, 220], [300, 300]), line([300, 300], [140, 180]), line([140, 180], [200, 100]))).toEqual([[200, 100]]);
  });
  it("tells two rooms drawn corner to corner apart", () => {
    const at = (x: number, y: number) => [line([x, y], [x + 100, y]), line([x + 100, y], [x + 100, y + 80]), line([x + 100, y + 80], [x, y + 80]), line([x, y + 80], [x, y])];
    for (const [first, second] of [[at(100, 100), at(200, 180)], [at(200, 180), at(100, 100)]])
      expect(sides(...first.flatMap((one, i) => [one, second[i]]))).toEqual([[100, 80], [100, 80]]);
  });
  it.each<[string, DrawAction[]]>([
    ["three lines", [line([100, 100], [300, 100]), line([300, 100], [300, 200]), line([300, 200], [100, 200])]],
    ["a gap in a corner", [line([100, 100], [300, 100]), line([300, 100], [300, 200]), line([300, 200], [100, 200]), line([100, 200], [100, 130])]],
    ["corners that are not right angles", [line([100, 100], [300, 100]), line([300, 100], [340, 200]), line([340, 200], [140, 200]), line([140, 200], [100, 100])]],
    ["a triangle", [line([100, 100], [300, 100]), line([300, 100], [300, 300]), line([300, 300], [100, 100])]],
    ["a circle", [mark("circle", [300, 300], [400, 300])]],
    ["a pen stroke", [mark("path", [100, 100], [100, 100], { points: [[100, 100], [300, 100], [300, 200], [100, 200], [100, 100]].map(([x, y]) => ({ x, y })) })]],
    ["a slip of the pen", [box([100, 100], [108, 300])]],
    ["four short lines across each other", [line([100, 100], [114, 100]), line([108, 97], [108, 111]), line([111, 106], [97, 106]), line([100, 109], [100, 95])]],
  ])("leaves %s alone and counts it", (_, actions) => {
    expect(read(...actions)).toEqual({ rooms: [], unread: actions.length });
  });
  it("does not read a rectangle that was erased or lost a wall", () => {
    expect(read(box([100, 100], [300, 200]), ...[[[90, 100], [310, 100]], [[300, 90], [300, 210]], [[310, 200], [90, 200]], [[100, 210], [100, 90]]].map(([a, b]) => eraser(a as XY, b as XY)))).toEqual({ rooms: [], unread: 0 });
    expect(read(box([100, 100], [300, 200]), eraser([150, 100], [250, 100])).rooms).toEqual([]);
  });
  it("does not count an eraser stroke as a mark", () => {
    expect(drawnRooms({ over: null, actions: [box([100, 100], [300, 200]), eraser([90, 150], [110, 150])] })).toMatchObject({ rooms: [{ width: 200 }], unread: 0 });
  });
  it("reads a room traced twice once", () => {
    expect(read(box([100, 100], [300, 200]), box([302, 201], [101, 99]))).toMatchObject({ rooms: [{ width: 200 }], unread: 0 });
  });
  it("never reads marks over a photo", () => {
    expect(drawnRooms(drawingDocument([box([100, 100], [300, 200])], "a".repeat(64)))).toBeNull();
  });
  it("reads only rectangles when there are too many lines to compare", () => {
    const room = [line([100, 100], [300, 100]), line([300, 100], [300, 200]), line([300, 200], [100, 200]), line([100, 200], [100, 100])];
    const others = Array.from({ length: MAX_WALL_LINES - 4 }, (_, i) => line([400, i], [450, i]));
    const read = (...actions: DrawAction[]) => drawnRooms({ over: null, actions })!;
    expect(read(...room, ...others)).toMatchObject({ rooms: [{ width: 200 }], unread: others.length });
    expect(read(...room, ...others, line([500, 0], [550, 0]), box([600, 100], [700, 200]))).toMatchObject({ rooms: [{ width: 100 }], unread: MAX_WALL_LINES + 1 });
  });
});

const none = { value: null, basis: "unresolved", source: null } as const;
const two = read(box([0, 0], [200, 100]), box([300, 0], [600, 150])).rooms;
describe("sizes", () => {
  it("are all unresolved without a length from the designer", () => {
    const { proposal, added } = withDrawnRooms(null, two, null);
    expect(added).toEqual(["room-drawn-1", "room-drawn-2"]);
    for (const room of proposal.rooms) for (const axis of ["width", "depth", "height"] as const) expect(room[axis]).toEqual({ value: null, basis: "unresolved", source: null });
  });
  it("follow from one given side; only that side is confirmed, and height stays open", () => {
    const { proposal: { rooms } } = withDrawnRooms(null, two, { room: 0, side: "depth", metres: 5 });
    expect(rooms.map((r) => [r.width, r.depth, r.height].map((d) => [d.value, d.basis]))).toEqual([
      [[10, "suggested"], [5, "confirmed"], [null, "unresolved"]],
      [[15, "suggested"], [7.5, "suggested"], [null, "unresolved"]],
    ]);
  });
  it.each([[{ room: 2, side: "width", metres: 5 }], [{ room: 0, side: "width", metres: 0 }], [{ room: 0, side: "width", metres: NaN }], [{ room: 0, side: "width", metres: 9000 }], [{ room: 1, side: "width", metres: 0.01 }]] as const)("refuse %o", (scale) => {
    expect(() => withDrawnRooms(null, two, scale)).toThrow();
  });
  it("make a row only when every size is there, and mark the ones nobody accepted", () => {
    let { proposal } = withDrawnRooms(null, two, { room: 0, side: "depth", metres: 5 });
    expect(proposal.rooms.map(roomRow)).toEqual([null, null]);
    ({ proposal } = confirmDimension(proposal, "room-drawn-1", "height", 4));
    expect(proposal.rooms.map(roomRow)).toEqual([{ element: "Drawn room 1", type: "set", quantity: 1, size: { width: 10, depth: 5, height: 4 }, material: "", sourcePhrase: null, assumedSize: { width: 10 } }, null]);
    expect(roomRow(confirmDimension(proposal, "room-drawn-1", "width", 10).proposal.rooms[0])!.assumedSize).toEqual({});
  });
});

describe("adding and taking back", () => {
  const own: Proposal = { version: 1, rooms: [{ id: "room-drawn-1", label: "Foyer", width: none, depth: none, height: none, source: null }], objects: [{ row: 0, roomId: "room-drawn-1" }], ambience: [], cues: [] };
  it("keeps the rooms that were there, and taking back gives the same proposal", () => {
    const { proposal, added } = withDrawnRooms(own, two, { room: 1, side: "width", metres: 6 });
    expect(proposal.rooms.map((r) => r.id)).toEqual(["room-drawn-1", "room-drawn-2", "room-drawn-3"]);
    expect(proposalIssues(proposal, "", 1)).toEqual([]);
    expect(withoutRooms(proposal, added)).toEqual(own);
  });
  it("keeps later edits, and leaves nothing pointing at a room that is gone", () => {
    const { proposal, added } = withDrawnRooms(own, two, null);
    const edited = { ...proposal, objects: [{ row: 0, roomId: "room-drawn-1" }, { row: 1, roomId: added[0] }], cues: [{ roomId: added[1], label: "Enter", cueId: null }], ambience: [{ roomId: added[0], descriptors: [], note: "calm" }] };
    const back = withoutRooms(edited, added);
    expect(back).toEqual({ ...own, objects: [own.objects[0], { row: 1, roomId: null }], cues: [{ roomId: null, label: "Enter", cueId: null }], ambience: [{ roomId: null, descriptors: [], note: "calm" }] });
    expect(proposalIssues(back, "", 2)).toEqual([]);
  });
  it("refuses more rooms than a breakdown holds", () => {
    const many = Array.from({ length: MAX_PROPOSAL_ROOMS }, () => two[0]);
    expect(withDrawnRooms(null, many, null).added).toHaveLength(MAX_PROPOSAL_ROOMS);
    expect(() => withDrawnRooms(own, many, null)).toThrow(/at most 24/);
  });
});

describe("rooms and rows of one draft", () => {
  const plain = (element: string): Breakdown["rows"][number] => ({ element, type: "set", quantity: 1, size: { width: 1, depth: 1, height: 1 }, material: "", sourcePhrase: null, source: null, assumed: true });
  const foyer = { version: 1, rooms: [{ id: "room-foyer", label: "Foyer", width: none, depth: none, height: none, source: null }], objects: [{ row: 1, roomId: "room-foyer" }], ambience: [], cues: [] } as Proposal;
  const before: RoomDraft = { rows: [plain("Plinth"), plain("Bench")], proposal: foyer };
  const added = (): RoomDraft => ({ ...before, proposal: withDrawnRooms(before.proposal, two, { room: 0, side: "depth", metres: 5 }).proposal });
  const names = (draft: RoomDraft) => drawnIn(draft).map(({ room, row }) => [room.id, row === null ? null : draft.rows[row].element]);
  const sound = (draft: RoomDraft) => expect(proposalIssues(draft.proposal!, "", draft.rows.length)).toEqual([]);

  it("gives a room one row with its height, once", () => {
    const tall = withRoomHeight(added(), "room-drawn-2", 4);
    expect(names(tall)).toEqual([["room-drawn-1", null], ["room-drawn-2", "Drawn room 2"]]);
    expect(withRoomHeight(tall, "room-drawn-2", 9)).toEqual(tall);
    sound(tall);
  });
  it("refuses a height while the plan has no size", () => {
    expect(() => withRoomHeight({ ...before, proposal: withDrawnRooms(foyer, two, null).proposal }, "room-drawn-1", 3)).toThrow(/no width or depth/);
  });
  it("keeps every room on its own row when another row goes", () => {
    const tall = withRoomHeight(withRoomHeight(added(), "room-drawn-2", 4), "room-drawn-1", 3);
    const less = withoutRows(tall, [0]);
    expect(names(less)).toEqual([["room-drawn-1", "Drawn room 1"], ["room-drawn-2", "Drawn room 2"]]);
    expect(less.proposal!.objects.find((o) => o.roomId === "room-foyer")).toEqual({ row: 0, roomId: "room-foyer" });
    sound(less);
    // Its own row gone, the room waits for a height again.
    const open = withoutRows(less, [1]);
    expect(names(open)).toEqual([["room-drawn-1", "Drawn room 1"], ["room-drawn-2", null]]);
    expect(open.proposal!.rooms.find((r) => r.id === "room-drawn-2")!.height).toEqual(none);
    sound(open);
  });
  it("takes back only the drawn rooms and their rows, with later edits kept", () => {
    const tall = withRoomHeight(withRoomHeight(added(), "room-drawn-1", 3), "room-drawn-2", 4);
    expect(withoutDrawnRooms(tall)).toEqual(before);
    const later = { ...tall, rows: [...tall.rows, plain("Lamp")] };
    expect(withoutDrawnRooms(later)).toEqual({ ...before, rows: [...before.rows, plain("Lamp")] });
    expect(withoutDrawnRooms({ rows: before.rows, proposal: null })).toEqual({ rows: before.rows, proposal: null });
  });
});

it("is stored, reopened and taken back through the breakdown routes", async () => {
  await resetDatabase();
  const user = await registerUser("drawn-rooms@example.test");
  const call = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("Cookie", user.cookie);
    headers.set("cf-connecting-ip", `203.0.113.40-${crypto.randomUUID()}`);
    const res = await app.fetch(new Request(`https://example.com${path}`, { ...init, headers }), env);
    return { status: res.status, body: (await res.json()) as Breakdown & { proposalIssues: string[] } };
  };
  const project = await call("/api/projects", json("POST", { title: "Drawn", category: "stage-design", chatType: "concept" }));
  const made = await call("/api/breakdowns/manual", json("POST", { projectId: project.body.id, brief: "Synthetic plan", discipline: "stage",
    rows: [{ element: "Plinth", type: "set", quantity: 1, size: { width: 1, depth: 1, height: 1 }, material: "", sourcePhrase: null }] }));
  const path = `/api/breakdowns/${made.body.id}`;
  const { proposal, added } = withDrawnRooms(made.body.proposal, two, { room: 0, side: "width", metres: 8 });
  expect((await call(path, json("PATCH", { proposal }))).status).toBe(200);
  const reopened = (await call(path)).body;
  expect(reopened.proposal!.rooms).toEqual(proposal.rooms);
  expect(reopened.proposal!.rooms.every((r) => r.height.basis === "unresolved")).toBe(true);
  expect(reopened).toMatchObject({ rows: made.body.rows, proposalIssues: [] });

  const { proposal: tall } = confirmDimension(reopened.proposal!, added[0], "height", 3.5);
  const stated = reopened.rows.map(({ source, assumed, ...row }) => row);
  const withRow = await call(path, json("PATCH", { proposal: tall, rows: [...stated, roomRow(tall.rooms[0])] }));
  expect(withRow.status).toBe(200);
  expect(withRow.body.rows[1]).toMatchObject({ element: "Drawn room 1", size: { width: 8, depth: 4, height: 3.5 }, assumedSize: { depth: 4 }, assumed: true });

  const back = await call(path, json("PATCH", { proposal: withoutRooms(tall, added), rows: stated }));
  expect(back.body.proposal).toEqual(proposalSchema.parse({ version: 1, rooms: [], objects: [], ambience: [], cues: [] }));
  expect(back.body.rows).toEqual(made.body.rows);
});
