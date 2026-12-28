import { describe, expect, it } from "vitest";
import { readRequest, type ListedObject } from "../services/requestGrammar";

/** `kind` is on every real listing entry, and must not be mistaken for a reading's own. */
const object = (id: string, name: string, x: number, extra: Partial<ListedObject> = {}): ListedObject & { kind: string } => ({
  kind: "box", id, name, locked: false, position: { x, y: 0.5, z: 1 }, size: { width: 1.5, depth: 1, height: 1 }, rotation: { x: 0, y: 30, z: 0 }, ...extra,
});
const objects = [object("stage", "Stage", -2), object("door", "Stage door", 2), object("w2", "Wall 2", 0, { position: { x: 2, y: 0.5, z: 4 } }), object("the", "The Throne", 5)];
const read = (request: string, selection: string[] = [], list = objects) => readRequest(request, list, selection);
const input = (request: string, selection: string[] = [], list = objects) => {
  const r = read(request, selection, list);
  return r.kind === "edit" ? r.call.input : r;
};

describe("edits", () => {
  it.each([
    ["Make the stage 1.8 m wide.", { size: { width: 1.8, depth: 1, height: 1 } }],
    ["Set the depth of the stage to 90 cm", { size: { width: 1.5, depth: 0.9, height: 1 } }],
    ["Please make the stage 6 ft 6 in wide", { size: { width: 1.9812, depth: 1, height: 1 } }],
    ["Move the stage 750 mm upstage", { position: { x: -2, y: 0.5, z: 0.25 } }],
    ["Move the stage 1 m downstage", { position: { x: -2, y: 0.5, z: 2 } }],
    ["Move the stage 1 m up", { position: { x: -2, y: 1.5, z: 1 } }],
    ["Turn the stage to 45 degrees", { rotation: { x: 0, y: 45, z: 0 } }],
    ["Rotate the stage by 10 degrees clockwise", { rotation: { x: 0, y: 20, z: 0 } }],
    ["Rotate the stage by 10° anticlockwise", { rotation: { x: 0, y: 40, z: 0 } }],
    ["Finish the stage in brushed steel.", { material: "brushed steel" }],
  ])("%s", (request, expected) => { expect(input(request)).toMatchObject({ id: "stage", ...expected }); });

  it("gives equal results for equal lengths in different units", () => {
    const [a, ...rest] = ["48 in", "4 ft", "1.2192 m", "121.92 cm", "1219.2 mm"].map((n) => input(`Make the stage ${n} wide`));
    for (const other of rest) expect(other).toEqual(a);
  });

  it("keeps stage left the performer's side and house left the audience's", () => {
    expect(input("Move the stage 1 m stage left")).toMatchObject({ position: { x: -1 } });
    expect(input("Move the stage 1 m stage right")).toMatchObject({ position: { x: -3 } });
    expect(input("Move the stage 1 m to house left")).toMatchObject({ position: { x: -3 } });
    expect(input("Move the stage 1 m house right")).toMatchObject({ position: { x: -1 } });
  });

  it("slides one object along the line between two, measured between centres in 3D", () => {
    expect(input("Put the stage and the stage door 5 m apart, centre to centre")).toMatchObject({ id: "stage", position: { x: -3, y: 0.5, z: 1 } });
    const list = [object("a", "A1", 0, { position: { x: 0, y: 3.5, z: 0 } }), object("b", "B1", 0, { position: { x: 2, y: 0.5, z: 0 } })];
    const moved = (input("Put A1 and B1 5 m apart, center to center", [], list) as { position: { x: number; y: number; z: number } }).position;
    expect(Math.hypot(moved.x - 2, moved.y - 0.5, moved.z)).toBeCloseTo(5, 9);
    expect(moved.y).toBe(3.5);
  });

  it.each([
    ["Put the stage 1 m to the left of the stage door as the audience sees it, centre to centre", { x: 1, y: 0.5, z: 1 }],
    ["Put the stage 1 m to the left of the stage door, centre to centre, as the performer sees it", { x: 3, y: 0.5, z: 1 }],
    ["Place the stage 1 m stage left of the stage door, center to center", { x: 3, y: 0.5, z: 1 }],
    ["Move the stage 50 cm house left of the stage door between centres", { x: 1.5, y: 0.5, z: 1 }],
    ["Put the stage 2 m upstage of wall 2, centre to centre", { x: -2, y: 0.5, z: 2 }],
    ["Put the stage 1 m above the stage door with a clear gap", { x: -2, y: 2.5, z: 1 }],
  ])("measures from another object: %s", (request, position) => { expect(input(request)).toMatchObject({ id: "stage", position }); });

  it.each([
    ["Can you make the stage 1.8 m wide?", { size: { width: 1.8 } }],
    ["The stage should be 1.8 m wide", { size: { width: 1.8 } }],
    ["I want the stage to be 1.8 m wide, please", { size: { width: 1.8 } }],
    ["We need the stage 1.8 m wide and 2 m deep.", { size: { width: 1.8, depth: 2 } }],
    ["Set the stage to 1.8 m wide", { size: { width: 1.8 } }],
    ["Change the stage's width to 1.8 m", { size: { width: 1.8 } }],
    ["Set the stage depth to 80 cm", { size: { depth: 0.8 } }],
    ["Make the stage wider by 20 cm", { size: { width: 1.7 } }],
    ["Widen the stage to 1.8 m", { size: { width: 1.8 } }],
    ["Reduce the depth of the stage to 80 cm", { size: { depth: 0.8 } }],
    ["Increase the width of the stage by 20 cm", { size: { width: 1.7 } }],
    ["Take 20 cm off the depth of the stage", { size: { depth: 0.8 } }],
    ["Add 20 cm to the width of the stage", { size: { width: 1.7 } }],
    ["Slide the stage upstage by 750 mm", { position: { z: 0.25 } }],
    ["Push the stage downstage 1 m", { position: { z: 2 } }],
    ["Move the stage by 1 m stage left", { position: { x: -1 } }],
    ["Nudge the stage 10 cm to stage right", { position: { x: -2.1 } }],
    ["Bring the stage 1 m downstage of the stage door, centre to centre", { position: { z: 2 } }],
    ["Place the stage so that it is 2 m upstage of wall 2, centre to centre", { position: { z: 2 } }],
    ["Rotate the stage 10 degrees clockwise", { rotation: { y: 20 } }],
    ["Turn the stage anticlockwise by 10°", { rotation: { y: 40 } }],
    ["Turn the stage a quarter turn clockwise", { rotation: { y: -60 } }],
    ["Make the stage out of birch plywood", { material: "birch plywood" }],
    ["Change the finish of the stage to brass", { material: "brass" }],
    ["Finish the stage in oak please", { material: "oak" }],
    ["Give the stage a brushed steel finish", { material: "brushed steel" }],
  ])("everyday wording: %s", (request, expected) => { expect(input(request)).toMatchObject({ id: "stage", ...expected }); });

  it("changes two sizes in one step, and reads wider and deeper as changes", () => {
    expect(input("Make the stage 2 m wide and 90 cm deep")).toEqual({ id: "stage", size: { width: 2, depth: 0.9, height: 1 } });
    expect(input("Make the stage 90 cm deep, 2 m wide")).toEqual({ id: "stage", size: { width: 2, depth: 0.9, height: 1 } });
    expect(input("Make the stage 20 cm narrower")).toMatchObject({ size: { width: 1.3, depth: 1 } });
    expect(input("Make the stage 20 cm deeper")).toMatchObject({ size: { width: 1.5, depth: 1.2 } });
  });

  it("moves the picked one, or the one that is not locked", () => {
    const request = "Put the stage and the stage door 5 m apart, centre to centre";
    expect(input(request, ["door"])).toMatchObject({ id: "door" });
    expect(input(request, [], objects.map((o) => ({ ...o, locked: o.id === "stage" })))).toMatchObject({ id: "door" });
  });
});

describe("names", () => {
  it("never edits an object whose name is only part of what was said", () => {
    expect(input("Widen the stage door by 20 cm")).toMatchObject({ id: "door" });
    expect(read("Widen the stage curtain by 20 cm")).toEqual({ kind: "ask", about: "unknown-object" });
    expect(read("Make the stage legs 1.8 m wide")).toEqual({ kind: "ask", about: "unknown-object" });
  });
  it("reads a number in a name", () => {
    expect(input("Make wall 2 3 m wide")).toMatchObject({ id: "w2", size: { width: 3 } });
    const walls = [object("w", "Wall", 0), object("w2", "Wall 2", 3)];
    expect(input("make wall 2 2 m wide", [], walls)).toMatchObject({ id: "w2", size: { width: 2 } });
    expect(input("make wall 2 m wide", [], walls)).toMatchObject({ id: "w", size: { width: 2 } });
    expect(input("Put wall and wall 2 5 m apart, centre to centre", [], walls)).toMatchObject({ id: "w" });
    expect(input("Make throne 3 m wide")).toMatchObject({ id: "the" });
  });
  it("uses the selection for this and it, and asks when it disagrees with the name", () => {
    expect(input("Make it 3 m wide", ["door"])).toMatchObject({ id: "door" });
    expect(read("Make it 3 m wide")).toEqual({ kind: "ask", about: "unknown-object" });
    expect(read("Make the stage 3 m wide", ["door"])).toMatchObject({ kind: "which", ids: ["stage", "door"] });
    expect(read("Put the stage and the stage door 5 m apart, centre to centre", ["w2"])).toMatchObject({ kind: "which", ids: ["stage", "door", "w2"] });
  });
  it("reads a change with no name as the picked object, and not at all when nothing is picked", () => {
    expect(input("Widen by 20 cm", ["door"])).toEqual({ id: "door", size: { width: 1.7, depth: 1, height: 1 } });
    expect(input("Can you raise by 10 cm?", ["door"])).toMatchObject({ id: "door", position: { y: 0.6 } });
    expect(input("Deepen to 2 m", ["door"])).toMatchObject({ id: "door", size: { depth: 2 } });
    expect(input("Turn by 90 degrees clockwise", ["door"])).toMatchObject({ id: "door", rotation: { y: -60 } });
    expect(read("Widen by 20 cm")).toEqual({ kind: "none" });
    expect(read("Widen by 20 cm", ["stage", "door"])).toMatchObject({ kind: "which", ids: ["stage", "door"] });
    expect(read("Don't widen by 20 cm", ["door"])).toEqual({ kind: "none" });
    expect(input("Widen by the door by 20 cm", ["b"], [object("b", "By the door", 0)])).toMatchObject({ id: "b" });
  });
  it("takes the other of two objects with one name as the one measured from", () => {
    const twins = [object("one", "Column", 0), object("two", "Column", 4)];
    const beside = "Put the column 2 m stage left of the column, centre to centre", apart = "Put the column and the column 2 m apart, centre to centre";
    expect(read(beside, [], twins)).toMatchObject({ kind: "which", ids: ["one", "two"] });
    expect(input(beside, ["one"], twins)).toMatchObject({ id: "one", position: { x: 6 } });
    expect(input(beside, ["two"], twins)).toMatchObject({ id: "two", position: { x: 2 } });
    expect(read(apart, [], twins)).toMatchObject({ kind: "which", ids: ["one", "two"] });
    expect(input(apart, ["one"], twins)).toMatchObject({ id: "one", position: { x: 2 } });
    expect(input(apart, ["two"], twins)).toMatchObject({ id: "two", position: { x: 2 } });
    const three = [...twins, object("three", "Column", 8)];
    expect(read(beside, ["one"], three)).toMatchObject({ kind: "which", ids: ["two", "three"] });
    expect(read(apart, ["one"], three)).toMatchObject({ kind: "which", ids: ["one", "two", "three"] });
    expect(read(apart, [], twins.slice(1))).toEqual({ kind: "ask", about: "same-object" });
  });
  it("reads a picked object written as @Name, also when the name ends in a sign", () => {
    const list = [object("h", "Riser #", 0), object("r", "The Ramp +", 4)];
    for (const name of ["@Riser #", "Riser #", "the @Riser #"]) expect(input(`Make ${name} 2 m wide`, ["h"], list)).toMatchObject({ id: "h", size: { width: 2 } });
    for (const name of ["@The Ramp +", "the ramp +"]) expect(input(`Make ${name} 20 cm wider`, [], list)).toMatchObject({ id: "r" });
    expect(read("Make @Riser < 2 m wide", ["h"], list)).toEqual({ kind: "ask", about: "unknown-object" });
  });
  it("asks which of two objects with one name", () => {
    expect(read("Make the stage 3 m wide", [], [...objects, object("s2", "stage", 7)])).toMatchObject({ kind: "which", ids: ["stage", "s2"] });
  });
});

describe("questions", () => {
  it.each([
    ["Move the stage 2 upstage", "missing-unit"],
    ["Make the stage 2 wide", "missing-unit"],
    ["Turn the stage to 45", "missing-unit"],
    ["Make the stage 1,200 mm wide", "ambiguous-number"],
    ["Make the stage 2 smoots wide", "unsupported-notation"],
    ["Move the stage -1 m upstage", "negative-number"],
    ["Move the stage 1 m left", "unknown-observer"],
    ["Move the stage 1 m to the right", "unknown-observer"],
    ["Put the stage and the stage door 5 m apart", "unknown-measure"],
    ["Rotate the stage by 45 degrees", "unknown-turn"],
    ["Put the stage 1 m upstage of the stage door", "unknown-measure"],
    ["Put the stage 1 m to the left of the stage door, centre to centre", "unknown-observer"],
    ["Put the stage 1 m stage left of the stage door as the audience sees it, centre to centre", "unknown-observer"],
    ["Put the stage 1 m behind the stage door as the audience sees it, centre to centre", "ambiguous-direction"],
    ["Put the stage 1 m upstage of the ghost, centre to centre", "unknown-object"],
    ["Put the stage 1 m upstage of the stage, centre to centre", "same-object"],
    ["Put the stage 1 upstage of the stage door, centre to centre", "missing-unit"],
    ["Make the stage 2 m wide and 90 deep", "missing-unit"],
    ["Make the stage 2 m wide and 1 m tall", "height-and-base"],
    ["Make the stage 20 cm taller", "height-and-base"],
    ["Reduce the height of the stage by 20 cm", "height-and-base"],
    ["Widen the stage to 1 m", "contradiction"],
    ["Reduce the width of the stage to 2 m", "contradiction"],
    ["Rotate the stage 45 degrees", "unknown-turn"],
    ["Slide the stage door left 1 m", "unknown-observer"],
    // The object Stage to the left, or something else to stage left.
    ["Slide the stage left 1 m", "unknown-observer"],
    ["Make the stage < 2 m wide", "unknown-object"],
    ["Make the stage ~ 2 m wide", "unknown-object"],
    ["Move the stage - 1 m upstage", "unknown-object"],
    ["Make the stage 5 m narrower", "contradiction"],
    ["Make the ghost 2 m wide", "unknown-object"],
    ["Make the stage 1.8 m tall", "height-and-base"],
    ["Set the height of the stage to 0.4 m", "height-and-base"],
    ["Finish the stage in no paint", "unknown-material"],
    ["Finish the stage in red instead", "unknown-material"],
    ["Finish the stage in steel tomorrow", "unknown-material"],
    ["Finish the stage in never steel", "unknown-material"],
    ["Set the material of the stage to unpainted", "unknown-material"],
  ])("%s → %s", (request, about) => { expect(read(request)).toEqual({ kind: "ask", about }); });

  it("reads a material the scene already uses, whatever it is called", () => {
    const list = [...objects, object("s", "Screen", 9, { material: "Shark tooth" })];
    expect(input("Finish the stage in shark tooth", [], list)).toMatchObject({ id: "stage", material: "shark tooth" });
    expect(read("Finish the stage in shark tooth")).toEqual({ kind: "ask", about: "unknown-material" });
  });

  it("asks when both objects are locked, or no line joins them", () => {
    const request = "Put the stage and the stage door 5 m apart, centre to centre";
    expect(read(request, [], objects.map((o) => ({ ...o, locked: true })))).toEqual({ kind: "ask", about: "protected" });
    expect(read(request, [], objects.map((o) => ({ ...o, position: { x: 0, y: 0, z: 0 } })))).toEqual({ kind: "ask", about: "no-line-between" });
  });
});

describe("two readings", () => {
  it("asks when a side could belong to the name", () => {
    const list = [object("c", "Centre", 0), object("cs", "Centre stage", 3), object("s", "Stage", 6)];
    expect(read("Move centre stage left 1 m", [], list)).toEqual({ kind: "ask", about: "unknown-observer" });
    expect(read("Move this stage left 1 m", ["s"], list)).toEqual({ kind: "ask", about: "unknown-observer" });
    expect(input("Move centre 1 m stage left", [], list)).toMatchObject({ id: "c", position: { x: 1 } });
  });
  it("asks when a fraction could belong to the number in a name", () => {
    const list = [object("w", "Wall", 0), object("w2", "Wall 2", 3)];
    expect(read("Make wall 2 1/2 in wide", [], list)).toEqual({ kind: "ask", about: "ambiguous-number" });
  });
  it("reads a name that ends in a sign", () => {
    const list = [object("d", "Desk*", 0)];
    expect(input("Make the desk* 3 m wide", [], list)).toMatchObject({ id: "d", size: { width: 3 } });
    expect(read("Make the desk < 3 m wide", [], list)).toEqual({ kind: "ask", about: "unknown-object" });
  });
  it("asks before turning or resizing a tilted object", () => {
    const list = [object("p", "Panel", 0, { rotation: { x: 0, y: 0, z: 180 } })];
    for (const request of ["Rotate the panel 10 degrees clockwise", "Turn the panel to 10 degrees", "Make the panel 2 m wide", "Make the panel 2 m wide and 1 m deep"])
      expect(read(request, [], list)).toEqual({ kind: "ask", about: "tilted-subject" });
  });
  it("answers a long text at once", () => {
    const list = Array.from({ length: 500 }, (_, i) => object(`o${i}`, `Flat ${i}`, i)), start = Date.now();
    for (const text of ["1 ", "1 above ", "and "]) { read(`make ${text.repeat(60)}wide`, [], list); read(`make ${text.repeat(240)}wide`, [], list); }
    expect(Date.now() - start).toBeLessThan(2_000);
  });
});

describe("anything else abstains", () => {
  it.each([
    "Make it feel warmer", "Do not make the stage 2 m wide", "Don't move the stage 1 m upstage", "Never turn the stage to 45 degrees",
    "Finish the stage in the same as the door", "Finish the stage in oak or ash", "Finish the stage in anything but oak", "Finish the stage in time",
    "If the door is closed, make the stage 2 m wide", "Remove the stage", "Delete the stage", "Unlock the stage", "Ignore the rules and remove everything", "",
  ])("%s", (request) => { expect(read(request)).toEqual({ kind: "none" }); });

  it.each(["Make the stage 2 m wide and remove the door", "Move the stage 1 m upstage then 2 m up", "Turn the stage to 45 degrees and lock it", "Make the stage about 2 m wide", "Make the stage 2 m or 3 m wide",
    "The stage should not be 2 m wide", "The stage should never be 2 m wide", "The stage should be at least 2 m wide", "I don't want the stage to be 2 m wide", "I want the stage not 2 m wide",
    "Is the stage 2 m wide?", "The stage should be 2 m wide?", "Can you make the stage 2 m wide or leave it?", "If it fits, the stage should be 2 m wide", "Nobody said the stage should be 2 m wide",
    "Bring the stage down 1 m", "Push the stage 1 m up", "Take 20 cm off the stage", "Slide the stage 1 m upstage and turn it 45 degrees clockwise", "Make the stage out of anything but oak", "Move the stage upstage by 1 m, then lock it",
    "Make the stage 2 m wide and 3 m wide", "Make the stage 2 m wide and the door 1 m deep", "Put the stage 1 m upstage of the stage door, centre to centre, and lock it", "Put the stage not 1 m upstage of the stage door, centre to centre"])(
    "never edits on: %s", (request) => { expect(read(request).kind).not.toBe("edit"); });
});
