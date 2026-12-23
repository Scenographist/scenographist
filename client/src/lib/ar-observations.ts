import { z } from "zod";
import { CALIBRATION_FORMAT, type Calibration } from "@shared/xr/calibration";

const point = z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() });
const date = z.string().refine(value => Number.isFinite(Date.parse(value)));
const id = z.string().min(1);
const calibrationRecord = z.object({
  format: z.literal(CALIBRATION_FORMAT),
  id,
  takeId: id,
  frame: z.literal("site-floor/y-up/m"),
  mode: z.literal("1:1"),
  transform: z.object({ yaw: z.number().finite(), translation: point }),
  references: z.array(z.object({
    id, take: point, site: point, verified: z.literal(true),
    unit: z.enum(["m", "cm", "mm", "ft", "in"]),
    provenance: z.object({
      method: z.enum(["total-station", "laser-measure", "tape", "drawing"]),
      by: z.string().nullable(), at: date, note: z.string().optional(),
    }),
  })).length(2),
  residuals: z.object({ baselineLengthM: z.number().finite().nonnegative() }),
  floorNormal: point,
  observedAt: date,
  supersedes: id.nullable(),
});
const observation = z.object({
  format: z.literal("scenographist.ar-observation/1"),
  qualification: z.literal("reference-only"),
  calibration: calibrationRecord,
});

export const observationPrefix = (takeId: string) => `scenographist:ar-observation:${encodeURIComponent(takeId)}:`;
const keyFor = (record: Calibration) => `${observationPrefix(record.takeId)}${encodeURIComponent(record.id)}`;

export function readArObservations(storage: Storage, takeId: string): { records: Calibration[]; unreadable: number } {
  const prefix = observationPrefix(takeId);
  const records: Calibration[] = [];
  let unreadable = 0;
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(prefix)) continue;
    try {
      const { calibration: record } = observation.parse(JSON.parse(storage.getItem(key) ?? "null"));
      if (record.takeId !== takeId || key !== keyFor(record)) { unreadable++; continue; }
      records.push(record);
    } catch { unreadable++; }
  }
  records.sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt) || a.id.localeCompare(b.id));
  return { records, unreadable };
}

export function saveArObservation(storage: Storage, calibration: Calibration) {
  const record = observation.parse({ format: "scenographist.ar-observation/1", qualification: "reference-only", calibration });
  const key = keyFor(record.calibration);
  const serialized = JSON.stringify(record);
  const previous = storage.getItem(key);
  if (previous === serialized) return;
  if (previous !== null) throw new Error("That calibration ID is already in use on this device");
  storage.setItem(key, serialized);
}
