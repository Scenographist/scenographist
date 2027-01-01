/**
 * What an attempt used (#1193). Whole numbers only: time is in milliseconds and
 * picture size in pixels, so nothing is rounded before it is priced.
 */
import { z } from "zod";

export const USAGE_UNITS = [
  "input-token", "cached-input-token", "output-token",
  /** Pixels times steps, for a picture. */
  "pixel-step",
  "gpu-millisecond",
  /** Length of the finished sound or film. */
  "output-millisecond",
  /** Pixels per frame times length, for film. */
  "pixel-millisecond",
] as const;
export type UsageUnit = (typeof USAGE_UNITS)[number];

const name = z.string().regex(/^[A-Za-z0-9@][A-Za-z0-9@._:/-]{0,199}$/);
export const usageReportSchema = z.object({
  model: name,
  modelVersion: name,
  startedMs: z.number().int().nonnegative(),
  endedMs: z.number().int().nonnegative(),
  meters: z.array(z.object({ unit: z.enum(USAGE_UNITS), quantity: z.number().int().nonnegative().safe() }).strict()).min(1).max(USAGE_UNITS.length),
}).strict()
  .refine((r) => r.endedMs >= r.startedMs, "Usage ends before it starts")
  .refine((r) => new Set(r.meters.map((m) => m.unit)).size === r.meters.length, "A unit is reported twice");
export type UsageReport = z.infer<typeof usageReportSchema>;
