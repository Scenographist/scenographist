/**
 * Authored synthetic seed examples for the experiential corpus (#375).
 * Written for this corpus by S11; no client work, no third-party material.
 * Each reference is a stand-in: its fingerprint is SHA-256 of the string
 * "authored:<name>", not of a real file.
 */
import type { ExampleInput } from "../../shared/corpus/example";
import type { SceneObjectInput } from "../../shared/scene";

const TICKS_PER_SECOND = 705_600_000; // S09 project ticks (T1, #380)

type Part = Pick<SceneObjectInput, "id" | "name" | "group" | "kind"> & {
  at: [number, number];
  size: [number, number, number];
  params?: Record<string, unknown>;
  locked?: boolean;
  y?: number;
};
function object(p: Part): SceneObjectInput {
  const [width, depth, height] = p.size;
  return {
    id: p.id,
    parentId: null,
    name: p.name,
    group: p.group,
    role: "",
    kind: p.kind,
    params: p.params ?? {},
    position: { x: p.at[0], y: p.y ?? height / 2, z: p.at[1] },
    size: { width, depth, height },
    rotation: { x: 0, y: 0, z: 0 },
    status: "blockout",
    asset: null,
    material: null,
    notes: null,
    visible: true,
    locked: p.locked ?? false,
  };
}
const granted = { status: "granted" as const, basis: "authored", recordedOn: "2026-12-11", recordedBy: "corpus-author" };
const camera = { sensorFormat: "Super 35", sensorWidth: 24.89, sensorHeight: 18.66, focalLength: 35, focusDistance: 5, aperture: 2.8, aspect: "2.39:1" };

const venueR0 = {
  discipline: "stage" as const,
  bounds: { width: 14, depth: 10, height: 7 },
  objects: [
    object({ id: "stage", name: "Stage platform", group: "set", kind: "platform", at: [0, -2.5], size: [8, 4, 0.6], params: { deckThickness: 0.1 } }),
    object({ id: "seating", name: "Seating rake", group: "set", kind: "volume", at: [0, 2], size: [10, 3, 1.5] }),
    object({ id: "control", name: "Control desk", group: "props", kind: "box", at: [6.2, 4], size: [1.5, 1, 1], locked: true }),
  ],
};
const venueR1 = { ...venueR0, objects: venueR0.objects.map((o) => (o.id === "seating" ? { ...o, position: { ...o.position, z: 2.5 } } : o)) };

export const venueMissingClearance: ExampleInput = {
  schema: "scenographist.experiential-example/v1",
  id: "venue-studio-theatre",
  familyId: "fam-studio-theatre",
  domain: "venue",
  brief: "A 14 m by 10 m studio theatre. End-on stage 8 m wide and 4 m deep, a seating rake for 120 facing it, a control desk at the back corner. The height to the lighting grid was not measured.",
  synthetic: true,
  privacy: { client: false },
  references: [{ id: "studio-plan", kind: "drawing", fingerprint: "cab00b3335cdb63b39da491ae8e8458ea75610d885dec4e0d0d0a3234272f56f", source: { origin: "authored", title: "Studio theatre plan (synthetic)" }, permission: granted }],
  measurements: [
    { target: "bounds", axis: "width", value: 14, provenance: "drawing", referenceId: "studio-plan" },
    { target: "bounds", axis: "depth", value: 10, provenance: "drawing", referenceId: "studio-plan" },
    { target: "bounds", axis: "clearance", value: null, provenance: "unmeasured", referenceId: null },
    { target: "stage", axis: "width", value: 8, provenance: "brief", referenceId: null },
    { target: "stage", axis: "depth", value: 4, provenance: "brief", referenceId: null },
    { target: "stage", axis: "height", value: 0.6, provenance: "estimated", referenceId: null },
  ],
  revisions: [
    { id: "r0", parent: null, recipe: venueR0 },
    { id: "r1", parent: "r0", recipe: venueR1 },
  ],
  constraints: [{ kind: "min-clearance", between: ["stage", "seating"], metres: 1.2 }],
  time: [
    { id: "house-half", kind: "cue", label: "House to half", cueId: null, targetTicks: 0, objectId: null },
    { id: "act-one", kind: "cue", label: "Act one lights up", cueId: null, targetTicks: 5 * TICKS_PER_SECOND, objectId: "stage" },
    { id: "room-tone", kind: "ambience", label: "Quiet room tone", cueId: null, targetTicks: null, objectId: null },
  ],
  edits: [
    {
      id: "aisle",
      before: "r0",
      after: "r1",
      ops: [{ type: "move", id: "seating", position: { x: 0, y: 0.75, z: 2.5 } }],
      rationale: "A 1 m gap in front of the rake is too tight for a wheelchair row; move the rake back 0.5 m.",
    },
  ],
  outcomes: [
    { revision: "r0", kind: "preview", result: "produced", note: "Synthetic preview." },
    { revision: "r1", kind: "build-sheet", result: "produced", note: "Synthetic build sheet." },
  ],
  reviews: [
    { revision: "r0", reviewer: "reviewer-a1", judgment: "revise", notes: "Front row clearance." },
    { revision: "r1", reviewer: "reviewer-a1", judgment: "accept", notes: "" },
  ],
  checks: [
    { revision: "r0", check: "min-clearance", passed: false, detail: "stage and seating are 1.00 m apart" },
    { revision: "r1", check: "min-clearance", passed: true, detail: "" },
  ],
};

export const exhibitRoute: ExampleInput = {
  schema: "scenographist.experiential-example/v1",
  id: "exhibit-tide-room",
  familyId: "fam-tide-room",
  domain: "exhibit",
  brief: "An interactive exhibit on tides in an 18 m by 8 m gallery. Visitors meet an introduction panel, then a tide model, then a hands-on wave table, in that order. Keep 1.5 m clear between the model and the wave table for wheelchairs. A low surf sound rises when a visitor reaches the wave table.",
  synthetic: true,
  privacy: { client: false },
  references: [{ id: "route-sketch", kind: "drawing", fingerprint: "a5a34783f4ce657f4df98109021c044f442269de504c27d023f43b0306430018", source: { origin: "authored", title: "Tide room route sketch (synthetic)" }, permission: granted }],
  measurements: [
    { target: "bounds", axis: "width", value: 18, provenance: "brief", referenceId: null },
    { target: "bounds", axis: "depth", value: 8, provenance: "brief", referenceId: null },
    { target: "bounds", axis: "height", value: 4, provenance: "drawing", referenceId: "route-sketch" },
  ],
  revisions: [
    {
      id: "r0",
      parent: null,
      recipe: {
        discipline: "interior",
        bounds: { width: 18, depth: 8, height: 4 },
        objects: [
          object({ id: "intro", name: "Introduction panel", group: "set", kind: "wall", at: [-6, -2], size: [2, 0.2, 2.2] }),
          object({ id: "tide-model", name: "Tide model", group: "props", kind: "box", at: [0, 0], size: [3, 2, 1.1] }),
          object({ id: "wave-table", name: "Wave table", group: "props", kind: "box", at: [5, 0], size: [2.5, 1.5, 0.9] }),
        ],
      },
    },
  ],
  constraints: [
    { kind: "route-order", stops: ["intro", "tide-model", "wave-table"] },
    { kind: "min-clearance", between: ["tide-model", "wave-table"], metres: 1.5 },
  ],
  time: [{ id: "surf", kind: "cue", label: "Surf rises at the wave table", cueId: null, targetTicks: null, objectId: "wave-table" }],
  edits: [],
  outcomes: [{ revision: "r0", kind: "preview", result: "produced", note: "Synthetic preview." }],
  reviews: [],
  checks: [{ revision: "r0", check: "route-order", passed: true, detail: "" }],
};

export const filmTwoCameras: ExampleInput = {
  schema: "scenographist.experiential-example/v1",
  id: "film-diner-set",
  familyId: "fam-diner-set",
  domain: "film",
  brief: "A diner set on a 20 m by 15 m stage: a counter along the back wall, two booths, and two marked camera positions, A on the wide and B on the counter close-up. The neon sign flickers on at 12 seconds.",
  synthetic: true,
  privacy: { client: false },
  references: [
    { id: "set-plan", kind: "drawing", fingerprint: "3201815906f3120eb9e1c11026a83dadb4b2a6bdabd1046fdbefdd2a134ba36c", source: { origin: "authored", title: "Diner floor plan (synthetic)" }, permission: granted },
    { id: "camera-notes", kind: "text", fingerprint: "bf18afc5f86827129e43391c58d77a2c90f7844da20c3a404e4a13d40058ee5a", source: { origin: "authored", title: "Camera notes (synthetic)" }, permission: granted },
  ],
  measurements: [
    { target: "bounds", axis: "width", value: 20, provenance: "brief", referenceId: null },
    { target: "bounds", axis: "depth", value: 15, provenance: "brief", referenceId: null },
    { target: "counter", axis: "width", value: 8, provenance: "drawing", referenceId: "set-plan" },
    { target: "cam-a", axis: "height", value: 0.5, provenance: "estimated", referenceId: "camera-notes" },
  ],
  revisions: [
    {
      id: "r0",
      parent: null,
      recipe: {
        discipline: "film",
        bounds: { width: 20, depth: 15, height: 8 },
        objects: [
          object({ id: "back-wall", name: "Back wall", group: "set", kind: "wall", at: [0, -6], size: [12, 0.3, 4], locked: true }),
          object({ id: "counter", name: "Counter", group: "set", kind: "box", at: [0, -4.5], size: [8, 1, 1.1] }),
          object({ id: "booth-1", name: "Booth 1", group: "set", kind: "box", at: [-4, -1], size: [2, 1.6, 1.2] }),
          object({ id: "booth-2", name: "Booth 2", group: "set", kind: "box", at: [4, -1], size: [2, 1.6, 1.2] }),
          object({ id: "cam-a", name: "Camera A (wide)", group: "cameras", kind: "camera", at: [0, 6], size: [0.5, 0.5, 0.5], y: 1.5, params: camera }),
          object({ id: "cam-b", name: "Camera B (counter)", group: "cameras", kind: "camera", at: [1.5, -2], size: [0.5, 0.5, 0.5], y: 1.3, params: { ...camera, focalLength: 85, focusDistance: 2.5 } }),
        ],
      },
    },
  ],
  constraints: [
    { kind: "camera-inside", cameraId: "cam-a" },
    { kind: "camera-inside", cameraId: "cam-b" },
    { kind: "min-clearance", between: ["booth-1", "booth-2"], metres: 4 },
  ],
  time: [{ id: "neon", kind: "cue", label: "Neon flickers on", cueId: null, targetTicks: 12 * TICKS_PER_SECOND, objectId: null }],
  edits: [],
  outcomes: [{ revision: "r0", kind: "take", result: "not-run", note: "No take recorded." }],
  reviews: [],
  checks: [],
};

export const authoredExamples = [venueMissingClearance, exhibitRoute, filmTwoCameras];
