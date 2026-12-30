/**
 * Stage equipment briefs (#1154): what a request for sound, projection,
 * lighting, screens and rigging should become. Written with the rules they
 * check, so they guard against regressions and are no measure of quality.
 * Synthetic; no client work. No model has been run on them.
 */
export interface StageBrief {
  id: string;
  area: "sound" | "projection" | "lighting" | "screens" | "rigging";
  brief: string;
  /** Exactly how many of each kind. */
  kinds: Record<string, number>;
}
export const stageBriefs: StageBrief[] = [
  { id: "sound-pa", area: "sound", brief: "A 14 m by 10 m stage with line arrays, four subwoofers, two stage monitors and a sound desk. A standing audience fills the floor.",
    kinds: { platform: 1, loudspeaker: 8, distribution: 1, standing_area: 1 } },
  { id: "sound-talk", area: "sound", brief: "A 10 m by 8 m room for a talk. Speakers either side of a platform, facing the seats.",
    kinds: { platform: 1, loudspeaker: 2, seating_block: 1 } },
  { id: "projection-front", area: "projection", brief: "A 12 m by 10 m stage with a projector and a projection screen, and seating.",
    kinds: { platform: 1, projector: 1, projection_surface: 1, seating_block: 1 } },
  { id: "projection-gauze", area: "projection", brief: "Hang a gauze across a 12 m by 9 m black box and light it with a projector.",
    kinds: { projector: 1, projection_surface: 1 } },
  { id: "lighting-wash", area: "lighting", brief: "A 12 m by 9 m black box with a truss carrying six fresnels and two moving heads, run from a lighting desk.",
    kinds: { lighting_position: 1, fixture: 8, distribution: 1 } },
  { id: "lighting-only", area: "lighting", brief: "Three spotlights over a 10 m by 8 m platform.",
    kinds: { platform: 1, lighting_position: 1, fixture: 3 } },
  { id: "screens-club", area: "screens", brief: "A 10 m by 8 m club stage with an LED screen behind the platform and two speakers.",
    kinds: { platform: 1, led_screen: 1, loudspeaker: 2 } },
  { id: "rigging-flown", area: "rigging", brief: "A 12 m by 9 m hall. Fly a truss on two hoists, with a power distro and two towers at the sides.",
    kinds: { lighting_position: 1, hoist: 2, distribution: 1, truss: 2 } },
];
