/**
 * What a lighting fixture's figures say about its light (#1152): a smooth beam
 * that is at half its peak at the beam angle and a tenth at the field angle.
 * Estimates for planning, not photometry: no lens, gel or dimmer curve is modelled.
 */
import type { FixtureParams } from "./schema";

const RAD = Math.PI / 180;
export const LIGHT_NOTICE = "Estimates from the figures above, not a photometric calculation. Lens, colour and dimmer losses are left out.";
/** Relative strength at an angle from the axis, 1 on the axis. Without a field angle the beam is an even cone. */
export function beamShape(p: Pick<FixtureParams, "beamAngle" | "fieldAngle">, degrees: number): number {
  const beam = p.beamAngle / 2, field = (p.fieldAngle ?? p.beamAngle) / 2, a = Math.abs(degrees);
  if (field <= beam * 1.001) return a <= beam ? 1 : 0;
  const n = Math.log(Math.log(10) / Math.LN2) / Math.log(field / beam);
  return Math.exp(-Math.LN2 * Math.pow(a / beam, n));
}
/** Candela on the axis for a stated output in lumens. Null when the output is unknown. */
export function peakCandela(p: Pick<FixtureParams, "beamAngle" | "fieldAngle" | "lumens">): number | null {
  if (p.lumens === undefined) return null;
  if ((p.fieldAngle ?? p.beamAngle) <= p.beamAngle * 1.001) return p.lumens / (2 * Math.PI * (1 - Math.cos((p.beamAngle / 2) * RAD)));
  // Simpson's rule over the forward half: the flux of a beam with a peak of 1 cd.
  const steps = 2000, h = 90 / steps;
  let sum = 0;
  for (let i = 0; i <= steps; i++) sum += (i === 0 || i === steps ? 1 : i % 2 ? 4 : 2) * beamShape(p, i * h) * Math.sin(i * h * RAD);
  return p.lumens / ((2 * Math.PI * sum * h * RAD) / 3);
}
/** Lux on a surface facing the light, at its level, `distance` metres along the axis. */
export function centreLux(p: Pick<FixtureParams, "beamAngle" | "fieldAngle" | "lumens" | "level">, distance: number): number | null {
  const peak = peakCandela(p);
  return peak === null || distance <= 0 ? null : (peak * (p.level ?? 1)) / distance ** 2;
}

/** CIE 1931 x, y of a black body, by the cubic fit of Kim et al. (1667 to 25000 K). */
export function planckianXy(kelvin: number): { x: number; y: number } {
  const t = Math.min(25000, Math.max(1667, kelvin)), p = (a: number, b: number, c: number, d: number, v: number) => ((a * v + b) * v + c) * v + d, r = 1000 / t;
  const x = t <= 4000 ? p(-0.2661239, -0.2343589, 0.8776956, 0.17991, r) : p(-3.0258469, 2.1070379, 0.2226347, 0.24039, r);
  const y = t <= 2222 ? p(-1.1063814, -1.3481102, 2.18555832, -0.20219683, x) : t <= 4000 ? p(-0.9549476, -1.37418593, 2.09137015, -0.16748867, x) : p(3.081758, -5.8733867, 3.75112997, -0.37001483, x);
  return { x, y };
}
/** Linear sRGB of a colour temperature, brightest channel 1. Neutral near 6500 K. */
export function kelvinRgb(kelvin: number): [number, number, number] {
  const { x, y } = planckianXy(kelvin), X = x / y, Z = (1 - x - y) / y;
  const rgb = [3.2404542 * X - 1.5371385 - 0.4985314 * Z, -0.969266 * X + 1.8760108 + 0.041556 * Z, 0.0556434 * X - 0.2040259 + 1.0572252 * Z].map((v) => Math.max(0, v)), most = Math.max(...rgb);
  return rgb.map((v) => v / most) as [number, number, number];
}
/** Whether a light uses a setting from #1152. */
export const hasLightSettings = (p: FixtureParams) => [p.lumens, p.level, p.fieldAngle, p.zoomMin, p.colourTemperature, p.gobo].some((v) => v !== undefined);
/** The pack note for what no file carries yet. */
export function fixtureLightWarning(objects: { kind: string; visible: boolean; name: string; params: unknown }[]): string | null {
  const found = objects.filter((o) => o.visible && o.kind === "fixture" && hasLightSettings(o.params as FixtureParams));
  if (!found.length) return null;
  const names = found.slice(0, 4).map((o) => o.name).join(", "), more = found.length > 4 ? ` and ${found.length - 4} more` : "";
  return `${names}${more}: output, level, field angle, zoom range, colour temperature and gobo are kept only as Scenographist data, which other applications may ignore. Colour and beam angle are written for them.`;
}
