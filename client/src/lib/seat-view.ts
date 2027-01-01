/** The scene as one seat sees it: the camera for the Studio's own viewport. Used by the Sightlines panel and by answers about seats (#1368). */
import type { ViewOverride } from "@/components/studio/viewport-bridge";
import { formatLength } from "@/lib/units";
import type { Scene } from "@shared/scene";
import { stageSettings } from "@shared/lens/stage/schema";
import { allSeats, seatName, stageCentre, type Seat } from "@shared/lens/stage/sightlines";
import type { SeatAt } from "@shared/sessions";

export function seatView(seat: Seat, target: { x: number; y: number; z: number }) {
  const dx = target.x - seat.eye.x,
    dy = target.y - seat.eye.y,
    dz = target.z - seat.eye.z;
  return {
    position: seat.eye,
    rotation: {
      x: (Math.atan2(dy, Math.hypot(dx, dz)) * 180) / Math.PI,
      y: (Math.atan2(-dx, -dz) * 180) / Math.PI,
      z: 0,
    },
    fov: 50,
    label: `${seatName(seat).replace("row", "Row")} · eye ${formatLength(seat.eye.y, undefined, 2)}`,
  };
}
/** The view from a seat that an answer names, or null once the scene has no such seat. */
export function viewFrom(scene: Scene, { objectId, row, number }: SeatAt): ViewOverride | null {
  const seat = allSeats(scene.objects.filter((o) => o.id === objectId)).find((s) => s.row === row && s.number === number);
  return seat ? seatView(seat, stageCentre(stageSettings(scene))) : null;
}
