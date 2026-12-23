import { useSyncExternalStore } from "react";
import { formatArea as formatAreaIn, formatLengthIn, type DisplayUnits } from "@shared/units";
import { formatVolume as formatVolumeIn, formatWorkshopLength, millimetres } from '@shared/units';
export type { DisplayUnits };

/**
 * The display units of the open scene (#18). Lengths are stored in metres;
 * the architecture lens can switch a scene to feet and inches, and every
 * length shown in Studio follows it. The studio page sets this from the
 * scene's settings; with no scene open it is metric.
 */
let current: DisplayUnits = "metric";
const listeners = new Set<() => void>();
export function setDisplayUnits(units: DisplayUnits) {
  if (units === current) return;
  current = units;
  listeners.forEach((l) => l());
}
export function getDisplayUnits() {
  return current;
}
/** Re-render when the scene's display units change. */
export function useDisplayUnits() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getDisplayUnits,
    getDisplayUnits,
  );
}

/** A length in the given units, or in the open scene's units. */
export function formatLength(value: number, units: DisplayUnits = current, digits = 1) {
  return formatLengthIn(value, units, digits);
}
export function formatArea(value: number, units: DisplayUnits = current) {
  return formatAreaIn(value, units);
}
export function formatVolume(value: number, units: DisplayUnits = current) { return formatVolumeIn(value, units); }
export function formatWorkshop(value: number, units: DisplayUnits = current) { return formatWorkshopLength(value, units); }
/** Workshop lengths: stored in metres, shown in whole millimetres (0.1 mm when fractional). */
export function formatMillimetres(metres: number) {
  const mm = millimetres(metres);
  return `${Number.isInteger(mm) ? mm.toFixed(0) : mm.toFixed(1)} mm`;
}
