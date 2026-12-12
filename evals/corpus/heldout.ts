/**
 * Held-out evaluation briefs (#375, #394). Authored by S11 for evaluation only:
 * never in a corpus manifest, never varied, never trained on. Every runner gets
 * exactly these briefs. Synthetic; no client work.
 */
import type { HeldOutBrief } from "../../shared/corpus/evaluate";

const T = 705_600_000; // S09 project ticks per second (T1, #380)

export const heldOutBriefs: HeldOutBrief[] = [
  {
    id: "heldout-venue-black-box",
    familyId: "heldout-fam-black-box",
    domain: "venue",
    discipline: "stage",
    brief: "A 12 m by 9 m black box studio. Place a stage platform at the far end, a seating volume facing it, and a lighting tower stage left. The blackout happens at 3 seconds.",
    features: [
      { name: "stage platform", matches: ["platform", "stage"] },
      { name: "seating", matches: ["seating", "seat"] },
      { name: "lighting tower", matches: ["tower", "lighting"] },
    ],
    constraints: [{ kind: "min-clearance", between: ["f0", "f1"], metres: 1 }],
    cues: [{ label: "Blackout", targetTicks: 3 * T }],
    edit: { objectIndex: 1, dx: 0.5 },
  },
  {
    id: "heldout-game-corridor",
    familyId: "heldout-fam-corridor",
    domain: "game",
    discipline: "game",
    brief: "A modular game corridor 30 m by 6 m. Put a door module, then a crate cluster, then a terminal along the corridor, in that order. An alarm sounds at 10 seconds.",
    features: [
      { name: "door module", matches: ["door"] },
      { name: "crate cluster", matches: ["crate"] },
      { name: "terminal", matches: ["terminal"] },
    ],
    constraints: [{ kind: "route-order", stops: ["f0", "f1", "f2"] }],
    cues: [{ label: "Alarm", targetTicks: 10 * T }],
    edit: { objectIndex: 2, dx: -0.5 },
  },
  {
    id: "heldout-film-kitchen",
    familyId: "heldout-fam-kitchen",
    domain: "film",
    discipline: "film",
    brief: "A kitchen set 16 m by 12 m with an island, a fridge and a camera on the wide. The kettle boils at 7.5 seconds.",
    features: [
      { name: "island", matches: ["island"] },
      { name: "fridge", matches: ["fridge"] },
      { name: "camera", matches: ["camera"] },
    ],
    constraints: [{ kind: "camera-inside", cameraId: "f2" }],
    cues: [{ label: "Kettle boils", targetTicks: 7.5 * T }],
    edit: { objectIndex: 0, dx: 0.25 },
  },
];
