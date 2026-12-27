/** Kind names only, with no imports, so any module can tell equipment apart without a cycle. */
export const TYPED_EQUIPMENT = [
  "loudspeaker", "projector", "projection_surface", "led_screen",
  "truss", "rigging_point", "hoist", "distribution", "cable",
] as const;
export type TypedEquipmentKind = (typeof TYPED_EQUIPMENT)[number];
export const isTypedEquipment = (kind: string): kind is TypedEquipmentKind => (TYPED_EQUIPMENT as readonly string[]).includes(kind);
/** Open lattices, lines and marks: nothing is hidden, lit or shaded by their box. */
export const OPEN_EQUIPMENT = ["truss", "rigging_point", "hoist", "cable"] as const;
/** Kinds whose box is only a handle or a mark, so nobody can walk into it. */
export const MARK_EQUIPMENT = ["rigging_point", "cable"] as const;
