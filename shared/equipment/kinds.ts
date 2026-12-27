/** Kind names only, with no imports, so any module can tell equipment apart without a cycle. */
export const TYPED_EQUIPMENT = ["loudspeaker", "projector", "projection_surface", "led_screen"] as const;
export type TypedEquipmentKind = (typeof TYPED_EQUIPMENT)[number];
export const isTypedEquipment = (kind: string): kind is TypedEquipmentKind => (TYPED_EQUIPMENT as readonly string[]).includes(kind);
