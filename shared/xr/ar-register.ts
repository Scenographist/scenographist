/**
 * #385: ties the AR session's own space to the site survey.
 *
 * A calibration maps the take onto surveyed site coordinates. The device knows
 * neither: its space starts wherever the session did. Holding the marker on the
 * same two marks gives the third side, a turn about the vertical and a shift.
 * The pointed marks are compared with the survey as it was typed; how well the
 * survey fits the take is the calibration's question, and is judged there.
 * Those pointed positions are kept apart from the survey. They place the picture;
 * they are never stored as references, and how well they agree is shown.
 */
import { surveyed, type Calibration } from "./calibration";
import { add, horizontal, length, rotateY, sub, vec, wrapAngle, yawOf, type Vec3 } from "./space";

export interface Turn { yaw: number; translation: Vec3 }
export interface Registration extends Turn { calibrationId: string; /** Distance between the marks: pointed minus surveyed, without its sign. */ mismatchM: number; /** Height between the marks: pointed minus surveyed, without its sign. */ heightMismatchM: number }

const MIN_APART_M = 0.5;

/** `points` are the two calibration marks, in the calibration's order, in the session's level space. */
export function registerSite(cal: Calibration, points: readonly [Vec3, Vec3], limitM: number): { ok: true; registration: Registration } | { ok: false; error: string } {
  const [a, b] = points, [sa, sb] = cal.references.map((r) => surveyed(cal, r));
  if (![a, b].every((p) => [p.x, p.y, p.z].every(Number.isFinite))) return { ok: false, error: "The marker had no position. Point at the floor and mark again." };
  if (horizontal(a, b) < MIN_APART_M) return { ok: false, error: `Both marks were pointed at the same place. Mark ${cal.references[0].id} first, then walk to ${cal.references[1].id}.` };
  const mismatchM = Math.abs(horizontal(a, b) - horizontal(sa, sb));
  if (mismatchM > limitM)
    return { ok: false, error: `The marks are ${horizontal(a, b).toFixed(2)} m apart here and ${horizontal(sa, sb).toFixed(2)} m apart in the survey. Check that these are the right marks, then mark both again.` };
  const heightMismatchM = Math.abs((b.y - a.y) - (sb.y - sa.y));
  if (heightMismatchM > limitM)
    return { ok: false, error: `The marks differ in height by ${(b.y - a.y).toFixed(2)} m here and ${(sb.y - sa.y).toFixed(2)} m in the survey. Check the heights and that the ring is on the floor, then mark both again.` };
  const yaw = wrapAngle(yawOf(sub(b, a)) - yawOf(sub(sb, sa)));
  // Share the difference between the two marks.
  const middle = (p: Vec3, q: Vec3) => vec((p.x + q.x) / 2, (p.y + q.y) / 2, (p.z + q.z) / 2);
  return { ok: true, registration: { calibrationId: cal.id, mismatchM, heightMismatchM, yaw, translation: sub(middle(a, b), rotateY(middle(sa, sb), yaw)) } };
}

/** A site point in the session's space, and the way back. */
export const siteToDevice = (r: Turn, site: Vec3) => add(rotateY(site, r.yaw), r.translation);
export const deviceToSite = (r: Turn, device: Vec3) => rotateY(sub(device, r.translation), -r.yaw);

/** The take's own coordinates in the session's space. */
export function takeToDevice(cal: Calibration, r: Turn): Turn {
  return { yaw: wrapAngle(cal.transform.yaw + r.yaw), translation: siteToDevice(r, cal.transform.translation) };
}

/**
 * WebXR spaces are level, so a floor found within the limit is read as level: its
 * small tilt is noise from the camera, not a slope to correct surveyed points by.
 * Anything else is passed on, and refused by the calibration. The record keeps the
 * tilt as it was read.
 */
export function levelFloor(normal: Vec3 | null, limitDeg = 10): Vec3 | null {
  if (!normal || !(length(normal) > 0)) return null;
  const tilt = (Math.acos(Math.max(-1, Math.min(1, normal.y / length(normal)))) * 180) / Math.PI;
  return tilt <= limitDeg ? vec(0, 1, 0) : normal;
}
