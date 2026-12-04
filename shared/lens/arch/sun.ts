// Sun position for the daylight preview (#18). A preview, not a compliance
// calculation. Uses the NOAA general solar position equations (fractional
// year, equation of time and declination series), which NOAA states are
// accurate to about one degree; tested against fixed cases in worker/test.
import { deg, rad, type Vec3 } from "../geometry";

export interface SunInput {
  latitude: number;
  longitude: number;
  /** Hours east of UTC for the given local date and time. */
  utcOffset: number;
  date: string; // YYYY-MM-DD
  time: string; // HH:MM local
}
export interface SunPosition {
  /** Degrees clockwise from true north. */
  azimuth: number;
  /** Degrees above the horizon; negative when the sun is down. */
  elevation: number;
}
function dayOfYear(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  const start = Date.UTC(y, 0, 1),
    day = Date.UTC(y, m - 1, d);
  return { doy: Math.round((day - start) / 86400000) + 1, leap: (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 };
}
export function sunPosition(input: SunInput): SunPosition {
  const { doy, leap } = dayOfYear(input.date);
  const [hh, mm] = input.time.split(":").map(Number);
  const hour = hh + mm / 60;
  const g = ((2 * Math.PI) / (leap ? 366 : 365)) * (doy - 1 + (hour - 12) / 24);
  const eqtime =
    229.18 *
    (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl =
    0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) +
    0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const offset = eqtime + 4 * input.longitude - 60 * input.utcOffset;
  const tst = hour * 60 + offset;
  const ha = rad(tst / 4 - 180);
  const lat = rad(input.latitude);
  const cosZenith = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(ha);
  const zenith = Math.acos(Math.min(1, Math.max(-1, cosZenith)));
  const azimuth =
    (deg(Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(lat) - Math.tan(decl) * Math.cos(lat))) + 180 + 360) % 360;
  return { azimuth, elevation: 90 - deg(zenith) };
}
/**
 * Unit vector towards the sun in scene coordinates. The scene's north angle
 * (#7, scene.settings.blockout.northAngle) is degrees clockwise in plan from
 * the scene's -Z axis.
 */
export function sunDirection(sun: SunPosition, northAngle: number): Vec3 {
  const t = rad(northAngle + sun.azimuth),
    e = rad(sun.elevation);
  return { x: Math.cos(e) * Math.sin(t), y: Math.sin(e), z: -Math.cos(e) * Math.cos(t) };
}
/** Hourly sun positions for the day, for drawing the sun-path arc. */
export function sunPath(input: Omit<SunInput, "time">, step = 0.5) {
  const out: (SunPosition & { time: string })[] = [];
  for (let h = 0; h < 24; h += step) {
    const time = `${String(Math.floor(h)).padStart(2, "0")}:${String(Math.round((h % 1) * 60)).padStart(2, "0")}`;
    out.push({ ...sunPosition({ ...input, time }), time });
  }
  return out;
}
/** Bundled locations so no geocoding service is called (open question on #18). */
export const cities = [
  { label: "London", latitude: 51.5074, longitude: -0.1278, utcOffset: 0 },
  { label: "New York", latitude: 40.7128, longitude: -74.006, utcOffset: -5 },
  { label: "Los Angeles", latitude: 34.0522, longitude: -118.2437, utcOffset: -8 },
  { label: "Montréal", latitude: 45.5019, longitude: -73.5674, utcOffset: -5 },
  { label: "Paris", latitude: 48.8566, longitude: 2.3522, utcOffset: 1 },
  { label: "Berlin", latitude: 52.52, longitude: 13.405, utcOffset: 1 },
  { label: "Dubai", latitude: 25.2048, longitude: 55.2708, utcOffset: 4 },
  { label: "Singapore", latitude: 1.3521, longitude: 103.8198, utcOffset: 8 },
  { label: "Tokyo", latitude: 35.6762, longitude: 139.6503, utcOffset: 9 },
  { label: "Sydney", latitude: -33.8688, longitude: 151.2093, utcOffset: 10 },
] as const;
