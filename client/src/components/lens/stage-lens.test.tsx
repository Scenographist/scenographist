import "@shared/registrations";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { applyOps, type Scene, type SceneObject, type SceneOp } from "@shared/scene";
import type { FixtureParams } from "@shared/lens/stage/schema";
import { viewportBridge } from "@/components/studio/viewport-bridge";
import { accept, base, mount, obj, stubSvgGeometry } from "./lens-test-utils";
import { FixtureInspector, hangFixture, LightingPositionInspector, parsePatchAddress } from "./stage";
import { rigMvr } from "@shared/export/mvr";
import { strFromU8, unzipSync } from "fflate";

const plans = vi.hoisted(() => ({ plan: null as null | (() => Promise<Uint8Array>) }));
vi.mock("@shared/export/plans", async (importOriginal) => {
  const real = await importOriginal<typeof import("@shared/export/plans")>();
  return { ...real, stagePlanPdf: (...args: Parameters<typeof real.stagePlanPdf>) => (plans.plan ? plans.plan() : real.stagePlanPdf(...args)) };
});

beforeAll(() => {
  stubSvgGeometry();
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  plans.plan = null;
});

const bar = obj({ id: "lx1", kind: "lighting_position", group: "lights", name: "LX 1", params: { type: "bar", label: "LX1", length: 10, height: 6 }, position: { x: 0, y: 6, z: -4 }, size: { width: 10, depth: 0.1, height: 0.1 } });
function rig(patch: Partial<FixtureParams>[]): Scene {
  let scene = base("stage", [bar]);
  patch.forEach((p, i) => {
    const op = hangFixture(bar, 1 + i, "profile", [], i + 1);
    if (op.type !== "add") throw new Error("expected an add");
    op.object.id = `f${i + 1}`;
    op.object.name = `Profile ${i + 1}`;
    op.object.params = { ...(op.object.params as FixtureParams), ...p };
    scene = accept(scene, [op]);
  });
  return scene;
}

it("stage: overlapping and duplicate patches are flagged on their rows and block MVR until fixed", () => {
  const scene = rig([{ channel: 1, address: 1 }, { channel: 1, address: 1 }]);
  mount(scene, "Light");
  const messages = screen.getAllByTestId("patch-problem").map((e) => e.textContent);
  expect(messages[0]).toContain("Channel 1 is also used by Profile 2");
  expect(messages[0]).toContain("Overlaps Profile 2 at DMX 1.001");
  expect(messages[1]).toContain("Overlaps Profile 1 at DMX 1.001");
  expect(screen.getByLabelText("Channel of Profile 1").getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByLabelText("DMX address of Profile 2").getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByTestId("patch-problems").textContent).toMatch(/^4 patch problems/);
  expect((screen.getByText("Rig MVR").closest("button") as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByText("Rig MVR (flat)").closest("button") as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByTestId("mvr-blocked").textContent).toContain("4 patch problems on 2 fixtures");
  cleanup();
  mount(rig([{ channel: 1, address: 1 }, { channel: 2, address: 2 }]), "Light");
  expect(screen.queryByTestId("patch-problem")).toBeNull();
  expect(screen.queryByTestId("mvr-blocked")).toBeNull();
  expect(screen.getByLabelText("Channel of Profile 1").getAttribute("aria-invalid")).toBeNull();
  expect((screen.getByText("Rig MVR").closest("button") as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByText("Rig MVR (flat)").closest("button") as HTMLButtonElement).disabled).toBe(false);
});

it("stage: with no fixtures the reason MVR is unavailable is visible", () => {
  mount(base("stage"), "Light");
  expect((screen.getByText("Rig MVR").closest("button") as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByText("Rig MVR (flat)").closest("button") as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByTestId("mvr-blocked").textContent).toMatch(/^No fixtures in the scene/);
});

it("stage: an export shows its writing status, keeps a failure inline and retries it", async () => {
  let finish!: (v: Uint8Array) => void;
  plans.plan = () => new Promise((r) => (finish = r));
  const m = mount(rig([{}]), "Light");
  fireEvent.click(screen.getByText("Ground plan PDF"));
  expect(screen.getByRole("status").textContent).toBe("Writing ground plan…");
  for (const name of ["Ground plan PDF", "Section PDF", "Rig MVR", "Rig MVR (flat)"]) expect((screen.getByText(name).closest("button") as HTMLButtonElement).disabled).toBe(true);
  await act(async () => finish(new Uint8Array([1])));
  expect(screen.queryByRole("status")).toBeNull();
  expect((screen.getByText("Ground plan PDF").closest("button") as HTMLButtonElement).disabled).toBe(false);

  const fail = vi.fn(async () => {
    throw new Error("Page too large");
  });
  plans.plan = fail;
  fireEvent.click(screen.getByText("Ground plan PDF"));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Writing ground plan failed: Page too large");
  expect(alert.textContent).toContain("The scene is unchanged");
  plans.plan = async () => new Uint8Array([1]);
  fireEvent.click(screen.getByText("Retry"));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(fail).toHaveBeenCalledTimes(1);
  expect(m.edits).toHaveLength(0);
});

const seating = (over: Partial<SceneObject> = {}) =>
  obj({
    id: "b",
    kind: "seating_block",
    name: "Seating A",
    params: { section: "A", rows: 2, seatsPerRow: 3, rowSpacing: 0.9, seatSpacing: 0.55, floorLevel: 0, risePerRow: 0.2, eyeHeight: 1.15, firstRow: "A", firstSeat: 1 },
    position: { x: 0, y: 0.7, z: 9 },
    size: { width: 1.65, depth: 1.8, height: 1.35 },
    ...over,
  });
async function openSightlines(scene: Scene) {
  const m = mount(scene, "Light");
  fireEvent.mouseDown(screen.getByText("Sightlines"));
  fireEvent.click(screen.getByText("Sightlines"));
  await waitFor(() => screen.getByTestId("sightline-summary"));
  return m;
}

it("stage: seats are reachable from the keyboard, Enter sits there and Escape leaves", async () => {
  await openSightlines(base("stage", [seating()]));
  const seats = screen.getAllByRole("button", { name: /^A [AB]\d/ });
  expect(seats).toHaveLength(6);
  expect(seats.map((s) => s.getAttribute("tabindex"))).toEqual(["0", "-1", "-1", "-1", "-1", "-1"]);
  act(() => seats[0].focus());
  expect(screen.getByTestId("seat-focus")).toBeTruthy();
  fireEvent.keyDown(seats[0], { key: "ArrowRight" });
  expect(document.activeElement).toBe(seats[1]);
  fireEvent.keyDown(seats[1], { key: "ArrowDown" });
  expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^A B2:/);
  fireEvent.keyDown(document.activeElement!, { key: "Enter" });
  const detail = screen.getByTestId("seat-detail").textContent!;
  expect(detail).toContain("row B, seat 2");
  expect(detail).toMatch(/to stage centre \d+\.\d m/);
  expect(viewportBridge.get().view?.label).toMatch(/^Row B, seat 2/);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByTestId("seat-detail")).toBeNull();
  expect(viewportBridge.get().view).toBeNull();
});

it("stage: the heat map switches between the acting area and the wings", async () => {
  await openSightlines(base("stage", [seating()]));
  expect(screen.getByTestId("heat-legend").textContent).toContain("100% of the acting area seen");
  fireEvent.click(screen.getByRole("radio", { name: "Sees wings" }));
  expect(screen.getByRole("radio", { name: "Sees wings" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByTestId("heat-legend").textContent).toContain("0% of the wings seen");
  expect(screen.getByTestId("wings-summary").textContent).toBe("6 of 6 seats see into the wings.");
  expect(screen.getAllByRole("button", { name: /^A A1/ })[0].getAttribute("aria-label")).toMatch(/sees \d+% of the wings/);
});

it("stage: Rig MVR (flat) downloads the same rig without group nesting (#144)", async () => {
  // Parent the fixtures to their bar so the nested file really nests them.
  const hung = rig([{}, { channel: 2, address: 2 }]);
  const scene = { ...hung, objects: hung.objects.map((o) => (o.kind === "fixture" ? { ...o, parentId: "lx1" } : o)) };
  const blobs: Blob[] = [];
  const names: string[] = [];
  (URL.createObjectURL as ReturnType<typeof vi.fn>).mockImplementation((b: Blob) => (blobs.push(b), "blob:x"));
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    names.push(this.download);
  });
  try {
    mount(scene, "Light");
    fireEvent.click(screen.getByText("Rig MVR"));
    await waitFor(() => expect((screen.getByText("Rig MVR (flat)").closest("button") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByText("Rig MVR (flat)"));
    await waitFor(() => expect(names).toHaveLength(2));
    expect(names[0]).toMatch(/-rig\.mvr$/);
    expect(names[1]).toMatch(/-rig-flat\.mvr$/);
    const xml = async (b: Blob) => strFromU8(unzipSync(new Uint8Array(await b.arrayBuffer()))["GeneralSceneDescription.xml"]);
    const nested = await xml(blobs[0]), flat = await xml(blobs[1]);
    const fixtureInGroup = /<GroupObject[^>]*>(?:(?!<\/GroupObject>)[\s\S])*<Fixture /;
    expect(nested).toMatch(fixtureInGroup);
    expect(flat).not.toMatch(fixtureInGroup);
    expect(flat).toBe(strFromU8(unzipSync(rigMvr(scene, { hierarchy: "flat" }))["GeneralSceneDescription.xml"]));
  } finally {
    click.mockRestore();
  }
});

const type = (label: string, value: string, how: "blur" | "enter" = "blur") => {
  const input = screen.getByLabelText(label) as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
  if (how === "blur") fireEvent.blur(input);
  else fireEvent.keyDown(input, { key: "Enter" });
  return input;
};

it("stage: a patch address outside its range goes back to the saved one with a reason (#848)", () => {
  const scene = rig([{ channel: 1, address: 1 }, { channel: 2, address: 2 }]);
  const m = mount(scene, "Light");
  const label = "DMX address of Profile 2";
  for (const [typed, reason] of [
    ["1.513", "addresses run from 1 to 512"],
    ["1.0", "addresses run from 1 to 512"],
    ["0.5", "universes run from 1 to 32767"],
    ["32768.1", "universes run from 1 to 32767"],
    ["1.0002", "use universe.address"],
    ["-1.2", "use universe.address"],
    ["1/7", "use universe.address"],
    ["two", "use universe.address"],
    ["", "use universe.address"],
  ]) for (const how of ["blur", "enter"] as const) {
    const input = type(label, typed, how);
    // The table shows what the scene holds, never the refused text.
    expect(input.value).toBe("1.002");
    const alert = screen.getByTestId("patch-refusal");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain(typed ? `“${typed}” was not saved` : "An empty value was not saved");
    expect(alert.textContent).toContain(reason);
    expect(alert.textContent).toContain("Still 1.002.");
    expect(input.getAttribute("aria-describedby")).toBe(alert.id);
  }
  expect(m.edits).toEqual([]);
  // The rig written now holds the address on screen.
  const xml = strFromU8(unzipSync(rigMvr(scene))["GeneralSceneDescription.xml"]);
  const written = Array.from(new DOMParser().parseFromString(xml, "text/xml").querySelectorAll("Fixture Address"), (a) => a.textContent);
  expect(written).toEqual(["1", "2"]);
  // Typing again clears the reason, and a valid address is committed once.
  fireEvent.change(screen.getByLabelText(label), { target: { value: "1.51" } });
  expect(screen.queryByTestId("patch-refusal")).toBeNull();
  type(label, "1.512", "enter");
  fireEvent.blur(screen.getByLabelText(label));
  expect(m.edits).toHaveLength(1);
  expect(accept(scene, m.edits[0]).objects.find((o) => o.id === "f2")!.params).toMatchObject({ universe: 1, address: 512 });
});

it("stage: patch addresses at the edges of the range are accepted, and the saved one is not written again", () => {
  expect(parsePatchAddress("1.1")).toEqual({ ok: true, value: { universe: 1, address: 1 } });
  expect(parsePatchAddress(" 32767.512 ")).toEqual({ ok: true, value: { universe: 32767, address: 512 } });
  const m = mount(rig([{ address: 2 }]), "Light");
  type("DMX address of Profile 1", "1.2");
  type("DMX address of Profile 1", "1.002");
  expect(m.edits).toEqual([]);
  expect(screen.queryByTestId("patch-refusal")).toBeNull();
});

it("stage: a multi-channel footprint past 512 or over a neighbour is kept, flagged and blocks MVR", () => {
  const scene = rig([{ channel: 1, address: 1 }, { channel: 2, type: "moving head", mode: "3ch", address: 10 }]);
  const m = mount(scene, "Light");
  type("DMX address of Profile 2", "1.511");
  const past = accept(scene, m.edits.at(-1)!);
  cleanup();
  mount(past, "Light");
  expect((screen.getByLabelText("DMX address of Profile 2") as HTMLInputElement).value).toBe("1.511");
  expect(screen.getByTestId("patch-problem").textContent).toContain("runs past address 512");
  expect((screen.getByText("Rig MVR").closest("button") as HTMLButtonElement).disabled).toBe(true);
  cleanup();
  const again = mount(scene, "Light");
  type("DMX address of Profile 1", "1.012");
  const over = accept(scene, again.edits.at(-1)!);
  cleanup();
  mount(over, "Light");
  expect(screen.getAllByTestId("patch-problem")[0].textContent).toContain("Overlaps Profile 2 at DMX 1.012");
  expect((screen.getByText("Rig MVR").closest("button") as HTMLButtonElement).disabled).toBe(true);
});

it("stage: a refused channel says why, in the table and in the fixture inspector", () => {
  const scene = rig([{ channel: 4, address: 2 }]);
  const m = mount(scene, "Light");
  expect(type("Channel of Profile 1", "0").value).toBe("4");
  expect(screen.getByTestId("patch-refusal").textContent).toContain("use a whole number from 1 to 99999. Still 4.");
  expect(m.edits).toEqual([]);
  cleanup();
  const edits: unknown[] = [];
  render(<FixtureInspector scene={scene} object={scene.objects.find((o) => o.id === "f1")!} onEdit={(ops) => edits.push(ops)} disabled={false} />);
  for (const [label, typed, saved] of [["Address", "513", "2"], ["Address", "1.5", "2"], ["Universe", "32768", "1"], ["Universe", "", "1"], ["Channel", "100000", "4"]]) {
    const input = type(label, typed);
    expect(input.value).toBe(saved);
    expect(document.getElementById(input.getAttribute("aria-describedby")!)!.textContent).toContain(`Still ${saved}.`);
  }
  expect(edits).toEqual([]);
  type("Address", "512");
  expect(edits).toMatchObject([[{ type: "set params", id: "f1", params: { address: 512 } }]]);
});

it("stage: in a 12 × 8 × 4 m playing area the default bar and fixture fit, and default seating is named as outside (#849)", async () => {
  const small = { ...base("stage"), bounds: { width: 12, depth: 8, height: 4 } };
  const m = mount(small, "Light");
  fireEvent.click(screen.getByText("Add bar"));
  const withBar = accept(small, m.edits[0]);
  const lx = withBar.objects[0];
  expect(lx.position.y).toBeCloseTo(3.95);
  expect((lx.params as { height: number }).height).toBe(lx.position.y);
  const hung = accept(withBar, [hangFixture(lx, 0.5, "profile", [], 1)]);
  m.rerender(hung);
  expect(screen.getByTestId("playing-area").textContent).toBe("Dashed outline: the playing area, 12.0 m × 8.0 m × 4.0 m, not the whole venue.");

  const tall = accept(hung, [{ type: "move", id: lx.id, position: { ...lx.position, y: 6 } }]);
  m.rerender(tall);
  expect(screen.getByTestId("playing-area").textContent).toContain("Outside it: LX 1 (2.05 m above).");

  fireEvent.mouseDown(screen.getByText("Sightlines"));
  fireEvent.click(screen.getByText("Sightlines"));
  fireEvent.click(screen.getByText("Add seating block"));
  m.rerender({ ...accept(tall, m.edits.at(-1)!), revision: 2 });
  await waitFor(() => screen.getByTestId("sightline-summary"));
  expect(screen.getByTestId("playing-area").textContent).toContain("Outside it: Seating A (8.20 m in front).");
});

it("stage: a bar says what it carries, and puts back fixtures an older edit left behind", () => {
  const scene = rig([{ channel: 1, address: 1 }, { channel: 2, address: 2 }]);
  const lx = (s: Scene) => s.objects.find((o) => o.id === "lx1")!;
  const show = (s: Scene, edits: SceneOp[][] = []) => (render(<LightingPositionInspector scene={s} object={lx(s)} onEdit={(ops) => edits.push(ops)} disabled={false} />), edits);
  show(scene);
  expect(screen.getByTestId("lighting-position-inspector").textContent).toContain("Carries 2 fixtures.");
  expect(screen.queryByRole("status")).toBeNull();
  cleanup();
  const broken = applyOps(scene, [{ type: "move", id: "lx1", position: { ...bar.position, y: 3 } }]);
  const edits = show(broken);
  expect(screen.getByRole("status").textContent).toContain("2 not where this bar holds them: Profile 1, Profile 2");
  fireEvent.click(screen.getByText("Put back on the bar"));
  const fixed = accept(broken, edits[0]);
  expect(lx(fixed).params).toMatchObject({ height: 3 });
  expect(fixed.objects.filter((o) => o.kind === "fixture").map((o) => o.position.y)).toEqual([2.75, 2.75]);
  cleanup();
  show(fixed);
  expect(screen.queryByRole("status")).toBeNull();
});
